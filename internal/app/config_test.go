package app

import (
	"testing"
)

func TestDefaultServeConfig(t *testing.T) {
	t.Setenv("ROUGHCAST_ADDR", "")
	t.Setenv("ROUGHCAST_DATA_DIR", "")
	t.Setenv("ROUGHCAST_FFMPEG", "")
	t.Setenv("ROUGHCAST_TTS", "")
	t.Setenv("ROUGHCAST_TTS_MODEL", "")
	t.Setenv("ROUGHCAST_TTS_VOICE", "")
	t.Setenv("ROUGHCAST_TTS_DATA", "")

	cfg := DefaultServeConfig()
	cfg.DataDir = t.TempDir()
	cfg, err := FinalizeServeConfig(cfg, false, false, false)
	if err != nil {
		t.Fatalf("finalize: %v", err)
	}
	if !cfg.Tray || !cfg.OpenBrowser {
		t.Fatalf("defaults: tray=%v openBrowser=%v, want both true", cfg.Tray, cfg.OpenBrowser)
	}
}

func TestFinalizeServeConfigHeadless(t *testing.T) {
	cfg := DefaultServeConfig()
	cfg.DataDir = t.TempDir()
	cfg, err := FinalizeServeConfig(cfg, false, false, true)
	if err != nil {
		t.Fatalf("finalize: %v", err)
	}
	if cfg.Tray || cfg.OpenBrowser {
		t.Fatalf("headless: tray=%v openBrowser=%v, want both false", cfg.Tray, cfg.OpenBrowser)
	}
}

func TestFinalizeServeConfigNoOpenKeepsTray(t *testing.T) {
	cfg := DefaultServeConfig()
	cfg.DataDir = t.TempDir()
	cfg, err := FinalizeServeConfig(cfg, false, true, false)
	if err != nil {
		t.Fatalf("finalize: %v", err)
	}
	if !cfg.Tray {
		t.Fatal("--no-open must keep the tray")
	}
	if cfg.OpenBrowser {
		t.Fatal("--no-open must not open a browser")
	}
}

func TestFinalizeServeConfigSocket(t *testing.T) {
	socket := t.TempDir() + "/roughcast.sock"
	cfg := DefaultServeConfig()
	cfg.Socket = socket
	cfg.DataDir = t.TempDir()
	cfg, err := FinalizeServeConfig(cfg, false, false, false)
	if err != nil {
		t.Fatalf("finalize: %v", err)
	}
	if cfg.Socket != socket {
		t.Fatalf("socket = %q", cfg.Socket)
	}
	if cfg.Tray || cfg.OpenBrowser {
		t.Fatalf("socket mode: tray=%v openBrowser=%v, want both false", cfg.Tray, cfg.OpenBrowser)
	}
}

func TestFinalizeServeConfigRejectsSocketAndAddr(t *testing.T) {
	cfg := DefaultServeConfig()
	cfg.Socket = t.TempDir() + "/roughcast.sock"
	cfg.Addr = "127.0.0.1:47801"
	cfg.DataDir = t.TempDir()
	if _, err := FinalizeServeConfig(cfg, true, false, false); err == nil {
		t.Fatal("want an error for --socket with --addr")
	}
}

func TestNewControlConfig(t *testing.T) {
	cfg, err := NewControlConfig("stop", " /tmp/data ")
	if err != nil {
		t.Fatalf("new control config: %v", err)
	}
	if cfg.Command != "stop" || cfg.DataDir != "/tmp/data" {
		t.Fatalf("cfg = %+v", cfg)
	}
	if _, err := NewControlConfig("unknown", "/tmp/data"); err == nil {
		t.Fatal("unknown ctl command should fail")
	}
	if _, err := NewControlConfig("stop", " "); err == nil {
		t.Fatal("empty data dir should fail")
	}
}
