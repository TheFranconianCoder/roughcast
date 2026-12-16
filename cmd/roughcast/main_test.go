package main

import (
	"bytes"
	"strings"
	"testing"

	"github.com/TheFranconianCoder/roughcast/internal/version"
)

func execute(t *testing.T, args ...string) (string, error) {
	t.Helper()
	root := newRootCmd()
	var out bytes.Buffer
	root.SetOut(&out)
	root.SetErr(&out)
	root.SetArgs(normalizeFlags(args))
	err := root.Execute()
	return out.String(), err
}

func TestVersionCommand(t *testing.T) {
	for _, args := range [][]string{{"version"}, {"--version"}, {"-version"}, {"serve", "--version"}, {"app", "--version"}} {
		out, err := execute(t, args...)
		if err != nil {
			t.Fatalf("%v failed: %v", args, err)
		}
		if strings.TrimSpace(out) != version.Full() {
			t.Fatalf("%v output = %q, want %q", args, out, version.Full())
		}
	}
}

func TestCommandTree(t *testing.T) {
	root := newRootCmd()
	want := map[string]bool{
		"serve": true, "ctl": true, "install": true, "uninstall": true,
		"status": true, "restart": true, "version": true,
	}
	for _, cmd := range root.Commands() {
		delete(want, cmd.Name())
	}
	if len(want) != 0 {
		t.Fatalf("missing commands: %v", want)
	}
	for _, cmd := range root.Commands() {
		if cmd.Name() == "completion" {
			t.Fatal("default completion command must be disabled")
		}
	}
	serve, _, err := root.Find([]string{"app"})
	if err != nil || serve.Name() != "serve" {
		t.Fatalf("app alias = %v, %v", serve, err)
	}
	ctl, _, err := root.Find([]string{"ctl", "stop"})
	if err != nil || ctl.Name() != "stop" {
		t.Fatalf("ctl stop = %v, %v", ctl, err)
	}
	for _, name := range []string{"pause", "resume"} {
		if sub, _, err := root.Find([]string{"ctl", name}); err != nil || sub.Name() != name {
			t.Fatalf("ctl %s = %v, %v", name, sub, err)
		}
	}
}

func TestHelp(t *testing.T) {
	out, err := execute(t, "--help")
	if err != nil {
		t.Fatalf("help failed: %v", err)
	}
	for _, want := range []string{"serve", "ctl", "version", "--data-dir"} {
		if !strings.Contains(out, want) {
			t.Fatalf("help output missing %q:\n%s", want, out)
		}
	}
}

func TestUnknownCommand(t *testing.T) {
	if _, err := execute(t, "does-not-exist"); err == nil {
		t.Fatal("unknown command should fail")
	}
}

func TestCtlWithoutSubcommand(t *testing.T) {
	if _, err := execute(t, "ctl"); err == nil {
		t.Fatal("ctl without subcommand should fail")
	}
}

func TestNormalizeFlags(t *testing.T) {
	got := normalizeFlags([]string{"-data-dir", "x", "--version", "-h", "--", "-data-dir"})
	want := []string{"--data-dir", "x", "--version", "-h", "--", "-data-dir"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("normalizeFlags = %v, want %v", got, want)
	}
}
