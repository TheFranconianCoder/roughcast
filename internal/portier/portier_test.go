package portier

import (
	"os"
	"slices"
	"testing"
	"time"
)

func TestRegisterArgsDirect(t *testing.T) {
	dir := t.TempDir()
	args, err := registerArgs(RegisterConfig{
		DataDir: dir,
		Name:    "roughcast",
		Mode:    "lazy",
		Exe:     "/bin/echo",
		Open:    true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(args, "--command") || !slices.Contains(args, "/bin/echo") {
		t.Fatalf("args = %#v", args)
	}
	if slices.Contains(args, "--mise") {
		t.Fatalf("direct registration used mise: %#v", args)
	}
	if !slices.Contains(args, "--arg=--data-dir") || !slices.Contains(args, "--arg="+dir) {
		t.Fatalf("data dir missing: %#v", args)
	}
}

func TestRegisterArgsMise(t *testing.T) {
	dir := t.TempDir()
	args, err := registerArgs(RegisterConfig{
		DataDir:  dir,
		Name:     "roughcast",
		Mode:     "eager",
		Mise:     true,
		MiseTool: "tk",
		MiseDir:  "/project",
		MiseBin:  "/bin/mise",
		Open:     false,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"--mise", "--mise-tool", "tk", "--mise-dir", "/project", "--mise-bin", "/bin/mise", "--open=false"} {
		if !slices.Contains(args, want) {
			t.Fatalf("args missing %q: %#v", want, args)
		}
	}
}

func TestStateRoundTrip(t *testing.T) {
	dir := t.TempDir()
	state := State{Name: "roughcast", Origin: "http://127.0.0.1:41001", RegisteredAt: time.Now().UTC().Truncate(time.Second)}
	if err := WriteState(dir, state); err != nil {
		t.Fatal(err)
	}
	got, err := ReadState(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got.Name != state.Name || got.Origin != state.Origin {
		t.Fatalf("state = %+v", got)
	}
	info, err := os.Stat(StatePath(dir))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm()&0o077 != 0 {
		t.Fatalf("state mode = %o", info.Mode().Perm())
	}
	if err := RemoveState(dir); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadState(dir); !os.IsNotExist(err) {
		t.Fatalf("read after remove: %v", err)
	}
}
