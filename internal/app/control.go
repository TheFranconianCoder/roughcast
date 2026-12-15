package app

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// RunControl sends a command to the running server.
func RunControl(cfg ControlConfig) error {
	info, err := ReadControlInfo(cfg.DataDir)
	if err != nil {
		return err
	}
	url := controlBase(info) + "/api/v1/control/" + cfg.Command

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, nil)
	if err != nil {
		return fmt.Errorf("build control request: %w", err)
	}
	req.Header.Set("X-Roughcast-Token", info.Token)
	resp, err := controlClient(info).Do(req)
	if err != nil {
		return fmt.Errorf("send %s: %w", cfg.Command, err)
	}
	defer resp.Body.Close() //nolint:errcheck
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("server rejected %s: %s (%s)", cfg.Command, resp.Status, strings.TrimSpace(string(body)))
	}
	fmt.Printf("%s sent\n", cfg.Command)
	return nil
}

func controlBase(info ControlInfo) string {
	if info.Socket != "" {
		return "http://portier"
	}
	base := strings.TrimRight(info.Addr, "/")
	if !strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://") {
		base = "http://" + base
	}
	return base
}

func controlClient(info ControlInfo) *http.Client {
	if info.Socket == "" {
		return &http.Client{Timeout: 5 * time.Second}
	}
	socket := info.Socket
	return &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			DisableKeepAlives: true,
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", socket)
			},
		},
	}
}

// getControl issues a GET with a context so the call participates in cancellation and deadlines.
func getControl(client *http.Client, url string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	return client.Do(req)
}

// ServerStatus is the local server's lifecycle and recording state.
type ServerStatus struct {
	Lifecycle string `json:"lifecycle"`
	Version   string `json:"version"`
	Busy      bool   `json:"busy"`
}

// Status reads the local server's state through control.json.
func Status(dataDir string) (ServerStatus, error) {
	info, err := ReadControlInfo(dataDir)
	if err != nil {
		return ServerStatus{}, err
	}
	resp, err := getControl(controlClient(info), controlBase(info)+"/api/v1/status")
	if err != nil {
		return ServerStatus{}, err
	}
	defer resp.Body.Close() //nolint:errcheck
	if resp.StatusCode == http.StatusNotFound {
		// Older servers only have /api/v1/health.
		resp, err = getControl(controlClient(info), controlBase(info)+"/api/v1/health")
		if err != nil {
			return ServerStatus{}, err
		}
		defer resp.Body.Close() //nolint:errcheck
	}
	if resp.StatusCode != http.StatusOK {
		return ServerStatus{}, fmt.Errorf("server status: %s", resp.Status)
	}
	var status ServerStatus
	if err := json.NewDecoder(resp.Body).Decode(&status); err != nil {
		return ServerStatus{}, err
	}
	if status.Lifecycle == "" {
		status.Lifecycle = "ready"
	}
	return status, nil
}

// IsRunning reports whether a local roughcast server answers.
func IsRunning(dataDir string) bool {
	_, err := Status(dataDir)
	return err == nil
}
