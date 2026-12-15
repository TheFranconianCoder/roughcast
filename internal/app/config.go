// Package app contains the process wiring that is not part of the take domain.
package app

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// ServeConfig is the headless local server configuration.
type ServeConfig struct {
	Addr             string
	Socket           string
	DataDir          string
	FFmpeg           string
	TTS              string
	TTSModel         string
	TTSVoice         string
	TTSData          string
	TTSProvider      string
	TTSLanguage      string
	AssemblyAIKey    string
	AssemblyAIRegion string
	OpenBrowser      bool
	Tray             bool
	ShowVersion      bool
}

// ControlConfig is the CLI configuration for `roughcast ctl`.
type ControlConfig struct {
	Command string
	DataDir string
}

// DefaultDataDir resolves the per-user data directory.
func DefaultDataDir() string {
	switch runtime.GOOS {
	case "darwin":
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, "Library", "Application Support", "roughcast")
		}
	case "windows":
		if dir := os.Getenv("LOCALAPPDATA"); dir != "" {
			return filepath.Join(dir, "roughcast")
		}
	default:
		if dir := os.Getenv("XDG_DATA_HOME"); dir != "" {
			return filepath.Join(dir, "roughcast")
		}
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, ".local", "share", "roughcast")
		}
	}
	return filepath.Join(".", "roughcast-data")
}

// ParseServeConfig parses the default serve command.
func ParseServeConfig(args []string) (ServeConfig, error) {
	cfg := ServeConfig{
		Addr:        envOr("ROUGHCAST_ADDR", "127.0.0.1:47801"),
		DataDir:     envOr("ROUGHCAST_DATA_DIR", DefaultDataDir()),
		OpenBrowser: true,
		Tray:        true,
	}
	fs := flag.NewFlagSet("roughcast", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&cfg.Addr, "addr", cfg.Addr, "listen address (loopback by default)")
	fs.StringVar(&cfg.Socket, "socket", "", "listen on a Unix domain socket (Portier mode)")
	fs.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "data directory")
	fs.StringVar(&cfg.FFmpeg, "ffmpeg", envOr("ROUGHCAST_FFMPEG", ""), "ffmpeg binary for MP4 export and voiceover (optional)")
	fs.StringVar(&cfg.TTS, "tts", envOr("ROUGHCAST_TTS", ""), "local text-to-speech binary (espeak-ng, espeak, piper or say)")
	fs.StringVar(&cfg.TTSModel, "tts-model", envOr("ROUGHCAST_TTS_MODEL", ""), "Piper voice model (.onnx)")
	fs.StringVar(&cfg.TTSVoice, "tts-voice", envOr("ROUGHCAST_TTS_VOICE", ""), "default text-to-speech voice")
	fs.StringVar(&cfg.TTSData, "tts-data", envOr("ROUGHCAST_TTS_DATA", ""), "eSpeak data directory for a bundled engine")
	fs.StringVar(&cfg.TTSProvider, "tts-provider", envOr("ROUGHCAST_TTS_PROVIDER", "local"), "text-to-speech provider: local or assemblyai")
	fs.StringVar(&cfg.TTSLanguage, "tts-language", envOr("ROUGHCAST_TTS_LANGUAGE", "english"), "AssemblyAI language (english, german, spanish, french, portuguese, italian)")
	fs.StringVar(&cfg.AssemblyAIKey, "assemblyai-api-key", envOr("ASSEMBLYAI_API_KEY", ""), "AssemblyAI API key (optional; the key stays on the server)")
	fs.StringVar(&cfg.AssemblyAIRegion, "assemblyai-region", envOr("ROUGHCAST_ASSEMBLYAI_REGION", "eu"), "AssemblyAI region: us or eu")
	noOpen := fs.Bool("no-open", false, "do not open a browser")
	headless := fs.Bool("headless", false, "run without the tray and without opening a browser")
	fs.BoolVar(&cfg.ShowVersion, "version", false, "print the version and exit")
	if err := fs.Parse(args); err != nil {
		return ServeConfig{}, err
	}
	if fs.NArg() != 0 {
		return ServeConfig{}, fmt.Errorf("unexpected arguments: %s", strings.Join(fs.Args(), " "))
	}
	addrSet := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == "addr" {
			addrSet = true
		}
	})
	cfg.Socket = strings.TrimSpace(cfg.Socket)
	if cfg.Socket != "" && addrSet {
		return ServeConfig{}, errors.New("--socket and --addr are mutually exclusive")
	}
	if cfg.Socket != "" {
		*headless = true
	}
	cfg.Tray = !*headless
	cfg.OpenBrowser = cfg.OpenBrowser && !*headless && !*noOpen
	cfg.DataDir = strings.TrimSpace(cfg.DataDir)
	if cfg.DataDir == "" {
		return ServeConfig{}, errors.New("data directory must not be empty")
	}
	cfg.FFmpeg = strings.TrimSpace(cfg.FFmpeg)
	cfg.TTS = strings.TrimSpace(cfg.TTS)
	cfg.TTSModel = strings.TrimSpace(cfg.TTSModel)
	cfg.TTSVoice = strings.TrimSpace(cfg.TTSVoice)
	cfg.TTSData = strings.TrimSpace(cfg.TTSData)
	cfg.TTSProvider = strings.ToLower(strings.TrimSpace(cfg.TTSProvider))
	cfg.TTSLanguage = strings.ToLower(strings.TrimSpace(cfg.TTSLanguage))
	cfg.AssemblyAIKey = strings.TrimSpace(cfg.AssemblyAIKey)
	cfg.AssemblyAIRegion = strings.ToLower(strings.TrimSpace(cfg.AssemblyAIRegion))
	if cfg.TTSProvider == "" {
		cfg.TTSProvider = "local"
	}
	if cfg.TTSLanguage == "" {
		cfg.TTSLanguage = "english"
	}
	if cfg.AssemblyAIRegion == "" {
		cfg.AssemblyAIRegion = "eu"
	}
	if cfg.FFmpeg == "" {
		if path, err := exec.LookPath("ffmpeg"); err == nil {
			cfg.FFmpeg = path
		}
	} else if path, err := exec.LookPath(cfg.FFmpeg); err == nil {
		cfg.FFmpeg = path
	} else {
		cfg.FFmpeg = ""
	}
	return cfg, nil
}

// ParseControlConfig parses `roughcast ctl <command>`.
func ParseControlConfig(args []string) (ControlConfig, error) {
	if len(args) == 0 {
		return ControlConfig{}, errors.New("usage: roughcast ctl stop|pause|resume")
	}
	if args[0] == "-h" || args[0] == "--help" {
		fmt.Fprint(os.Stderr, "usage: roughcast ctl stop|pause|resume [--data-dir DIR]\n")
		return ControlConfig{}, flag.ErrHelp
	}
	command := args[0]
	switch command {
	case "stop", "pause", "resume":
	default:
		return ControlConfig{}, fmt.Errorf("unknown command %q (want stop, pause or resume)", command)
	}
	cfg := ControlConfig{
		Command: command,
		DataDir: envOr("ROUGHCAST_DATA_DIR", DefaultDataDir()),
	}
	fs := flag.NewFlagSet("roughcast ctl", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "data directory")
	if err := fs.Parse(args[1:]); err != nil {
		return ControlConfig{}, err
	}
	if fs.NArg() != 0 {
		return ControlConfig{}, fmt.Errorf("unexpected arguments: %s", strings.Join(fs.Args(), " "))
	}
	cfg.DataDir = strings.TrimSpace(cfg.DataDir)
	if cfg.DataDir == "" {
		return ControlConfig{}, errors.New("data directory must not be empty")
	}
	return cfg, nil
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

// ControlInfo is written by the server so the CLI can find the running instance.
type ControlInfo struct {
	Addr   string `json:"addr"`
	Socket string `json:"socket,omitempty"`
	Token  string `json:"token"`
}

// EnsureToken returns the control token, creating it on first use.
func EnsureToken(dataDir string) (string, error) {
	path := filepath.Join(dataDir, "control.token")
	if raw, err := os.ReadFile(path); err == nil {
		token := strings.TrimSpace(string(raw))
		if token != "" {
			return token, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("read control token: %w", err)
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("generate control token: %w", err)
	}
	token := hex.EncodeToString(raw)
	if err := os.WriteFile(path, []byte(token+"\n"), 0o600); err != nil {
		return "", fmt.Errorf("write control token: %w", err)
	}
	return token, nil
}

// WriteControlInfo writes the running server address and token atomically.
func WriteControlInfo(dataDir string, info ControlInfo) error {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return fmt.Errorf("create data directory: %w", err)
	}
	raw, err := json.Marshal(info)
	if err != nil {
		return fmt.Errorf("encode control info: %w", err)
	}
	path := filepath.Join(dataDir, "control.json")
	tmp, err := os.CreateTemp(dataDir, "control-*.tmp")
	if err != nil {
		return fmt.Errorf("create control info: %w", err)
	}
	tmpName := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}()
	if err := tmp.Chmod(0o600); err != nil {
		return fmt.Errorf("chmod control info: %w", err)
	}
	if _, err := tmp.Write(append(raw, '\n')); err != nil {
		return fmt.Errorf("write control info: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close control info: %w", err)
	}
	if err := os.Rename(tmpName, path); err != nil {
		return fmt.Errorf("install control info: %w", err)
	}
	return nil
}

// ReadControlInfo reads the running server address and token.
func ReadControlInfo(dataDir string) (ControlInfo, error) {
	raw, err := os.ReadFile(filepath.Join(dataDir, "control.json"))
	if err != nil {
		return ControlInfo{}, fmt.Errorf("read control info (is roughcast running?): %w", err)
	}
	var info ControlInfo
	if err := json.Unmarshal(raw, &info); err != nil {
		return ControlInfo{}, fmt.Errorf("parse control info: %w", err)
	}
	if info.Token == "" || (info.Addr == "" && info.Socket == "") {
		return ControlInfo{}, errors.New("control info is incomplete")
	}
	return info, nil
}
