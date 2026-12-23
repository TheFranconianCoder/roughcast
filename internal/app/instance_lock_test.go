package app

import (
	"errors"
	"net"
	"path/filepath"
	"testing"
)

func TestInstanceLockIsExclusiveAndReusable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "app.sock.lock")
	first, err := AcquireInstanceLock(path)
	if err != nil {
		t.Fatalf("first lock: %v", err)
	}
	if second, err := AcquireInstanceLock(path); err == nil {
		second.Release()
		t.Fatal("second lock succeeded while the first was held")
	} else if !errors.Is(err, ErrInstanceLocked) {
		t.Fatalf("second lock error = %v, want ErrInstanceLocked", err)
	}
	first.Release()

	third, err := AcquireInstanceLock(path)
	if err != nil {
		t.Fatalf("lock after release: %v", err)
	}
	third.Release()
}

func TestSocketAcceptsOnlyLiveListener(t *testing.T) {
	path := filepath.Join(t.TempDir(), "app.sock")
	if SocketAccepts(path) {
		t.Fatal("missing socket unexpectedly accepted")
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Skipf("unix sockets unavailable: %v", err)
	}
	defer ln.Close()
	if !SocketAccepts(path) {
		t.Fatal("live socket was not detected")
	}
	_ = ln.Close()
	if SocketAccepts(path) {
		t.Fatal("closed socket was reported live")
	}
}
