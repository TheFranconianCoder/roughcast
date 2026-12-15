// Package portier is Roughcast's optional bridge to the Portier agent. It only
// runs when the user asks for it; the normal binary never imports this package.
package portier

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const stateFile = "portier.json"

// State is the pointer from this Roughcast data directory to its Portier
// registration. The registration name is the identity, not the binary path.
type State struct {
	Name         string    `json:"name"`
	Origin       string    `json:"origin"`
	RegisteredAt time.Time `json:"registered_at"`
}

// AppStatus mirrors the subset of portier's AppStatus this app prints.
type AppStatus struct {
	Name       string `json:"name"`
	Origin     string `json:"origin"`
	Mode       string `json:"mode"`
	State      string `json:"state"`
	Runner     string `json:"runner"`
	MiseTool   string `json:"mise_tool"`
	MiseDir    string `json:"mise_dir"`
	LastError  string `json:"last_error"`
	AppVersion string `json:"app_version"`
}

// RegisterConfig describes the registration request.
type RegisterConfig struct {
	DataDir  string
	Name     string
	Mode     string
	Exe      string
	Mise     bool
	MiseTool string
	MiseDir  string
	MiseBin  string
	Open     bool
}

// Find locates the portier CLI.
func Find() (string, error) {
	path, err := exec.LookPath("portier")
	if err != nil {
		return "", errors.New("portier is required for this command: install it from a release or with `go install github.com/TheFranconianCoder/portier/cmd/portier@latest`")
	}
	return path, nil
}

// StatePath returns the registration pointer for a data directory.
func StatePath(dataDir string) string {
	return filepath.Join(dataDir, stateFile)
}

// ReadState reads the pointer. A missing file is os.ErrNotExist.
func ReadState(dataDir string) (State, error) {
	raw, err := os.ReadFile(StatePath(dataDir))
	if err != nil {
		return State{}, err
	}
	var state State
	if err := json.Unmarshal(raw, &state); err != nil {
		return State{}, fmt.Errorf("parse %s: %w", StatePath(dataDir), err)
	}
	if state.Name == "" {
		return State{}, fmt.Errorf("%s has no registration name", StatePath(dataDir))
	}
	return state, nil
}

// WriteState stores the pointer atomically.
func WriteState(dataDir string, state State) error {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	path := StatePath(dataDir)
	tmp, err := os.CreateTemp(dataDir, "portier-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}()
	if err := tmp.Chmod(0o600); err != nil {
		return err
	}
	if _, err := tmp.Write(append(raw, '\n')); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}

// RemoveState removes the pointer; a missing file is fine.
func RemoveState(dataDir string) error {
	err := os.Remove(StatePath(dataDir))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// Register registers this Roughcast installation and stores the pointer.
func Register(ctx context.Context, cfg RegisterConfig) (AppStatus, State, error) {
	if strings.TrimSpace(cfg.DataDir) == "" {
		return AppStatus{}, State{}, errors.New("data directory is empty")
	}
	bin, err := Find()
	if err != nil {
		return AppStatus{}, State{}, err
	}
	args, err := registerArgs(cfg)
	if err != nil {
		return AppStatus{}, State{}, err
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		return AppStatus{}, State{}, fmt.Errorf("portier register: %w", err)
	}
	var status AppStatus
	if err := json.Unmarshal(stdout.Bytes(), &status); err != nil {
		return AppStatus{}, State{}, fmt.Errorf("parse portier response: %w", err)
	}
	if status.Name == "" {
		return AppStatus{}, State{}, errors.New("portier returned no app name")
	}
	state := State{Name: status.Name, Origin: status.Origin, RegisteredAt: time.Now().UTC()}
	if err := WriteState(cfg.DataDir, state); err != nil {
		return AppStatus{}, State{}, err
	}
	return status, state, nil
}

func registerArgs(cfg RegisterConfig) ([]string, error) {
	dataDir, err := filepath.Abs(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	name := strings.TrimSpace(cfg.Name)
	if name == "" {
		name = "roughcast"
	}
	mode := strings.TrimSpace(cfg.Mode)
	if mode == "" {
		mode = "lazy"
	}
	args := []string{
		"register",
		"--name", name,
		"--arg=serve",
		"--arg=--data-dir",
		"--arg=" + dataDir,
		"--mode", mode,
		"--health", "/api/v1/status",
		"--quit", "/api/v1/quit",
		"--json",
	}
	if cfg.Mise {
		tool := strings.TrimSpace(cfg.MiseTool)
		if tool == "" {
			tool = name
		}
		args = append(args, "--mise", "--mise-tool", tool)
		if dir := strings.TrimSpace(cfg.MiseDir); dir != "" {
			args = append(args, "--mise-dir", dir)
		}
		if bin := strings.TrimSpace(cfg.MiseBin); bin != "" {
			args = append(args, "--mise-bin", bin)
		}
	} else {
		exe := strings.TrimSpace(cfg.Exe)
		if exe == "" {
			return nil, errors.New("executable path is empty")
		}
		abs, err := filepath.Abs(exe)
		if err != nil {
			return nil, err
		}
		args = append(args, "--command", abs)
	}
	if !cfg.Open {
		args = append(args, "--open=false")
	}
	return args, nil
}

// Status reads a registration through the portier CLI.
func Status(ctx context.Context, name string) (AppStatus, error) {
	bin, err := Find()
	if err != nil {
		return AppStatus{}, err
	}
	cmd := exec.CommandContext(ctx, bin, "status", name, "--json")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return AppStatus{}, errors.New(msg)
	}
	var status AppStatus
	if err := json.Unmarshal(stdout.Bytes(), &status); err != nil {
		return AppStatus{}, fmt.Errorf("parse portier status: %w", err)
	}
	return status, nil
}

// Unregister removes the registration.
func Unregister(ctx context.Context, name string) error {
	bin, err := Find()
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, bin, "unregister", name)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

// Restart asks portier to restart the managed app.
func Restart(ctx context.Context, name string) error {
	bin, err := Find()
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, bin, "restart-app", name)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

// IsVersionedPath reports whether path points into a mise install directory.
func IsVersionedPath(path string) bool {
	slashed := filepath.ToSlash(path)
	return strings.Contains(slashed, "/mise/installs/") || strings.Contains(slashed, "/.local/share/mise/installs/")
}
