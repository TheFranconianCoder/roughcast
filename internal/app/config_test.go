package app

import (
	"testing"
)

func TestParseServeConfigDefaults(t *testing.T) {
	t.Setenv("ROUGHCAST_ADDR", "")
	t.Setenv("ROUGHCAST_DATA_DIR", "")
	t.Setenv("ROUGHCAST_FFMPEG", "")
	t.Setenv("ROUGHCAST_TTS", "")
	t.Setenv("ROUGHCAST_TTS_MODEL", "")
	t.Setenv("ROUGHCAST_TTS_VOICE", "")
	t.Setenv("ROUGHCAST_TTS_DATA", "")

	cfg, err := ParseServeConfig([]string{"--data-dir", t.TempDir()})
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if !cfg.Tray || !cfg.OpenBrowser {
		t.Fatalf("defaults: tray=%v openBrowser=%v, want both true", cfg.Tray, cfg.OpenBrowser)
	}
}

func TestParseServeConfigHeadless(t *testing.T) {
	cfg, err := ParseServeConfig([]string{"--headless", "--data-dir", t.TempDir()})
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if cfg.Tray || cfg.OpenBrowser {
		t.Fatalf("headless: tray=%v openBrowser=%v, want both false", cfg.Tray, cfg.OpenBrowser)
	}
}

func TestParseServeConfigNoOpenKeepsTray(t *testing.T) {
	cfg, err := ParseServeConfig([]string{"--no-open", "--data-dir", t.TempDir()})
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if !cfg.Tray {
		t.Fatal("--no-open must keep the tray")
	}
	if cfg.OpenBrowser {
		t.Fatal("--no-open must not open a browser")
	}
}

func TestParseServeConfigSocket(t *testing.T) {
	socket := t.TempDir() + "/roughcast.sock"
	cfg, err := ParseServeConfig([]string{"--socket", socket, "--data-dir", t.TempDir()})
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if cfg.Socket != socket {
		t.Fatalf("socket = %q", cfg.Socket)
	}
	if cfg.Tray || cfg.OpenBrowser {
		t.Fatalf("socket mode: tray=%v openBrowser=%v, want both false", cfg.Tray, cfg.OpenBrowser)
	}
}

func TestParseServeConfigRejectsSocketAndAddr(t *testing.T) {
	if _, err := ParseServeConfig([]string{
		"--socket", t.TempDir() + "/roughcast.sock",
		"--addr", "127.0.0.1:47801",
		"--data-dir", t.TempDir(),
	}); err == nil {
		t.Fatal("want an error for --socket with --addr")
	}
}
