package app

import (
	"context"
	"net"
	"time"
)

// SocketAccepts reports whether a live listener answers on path. A stale
// socket file from a crashed process is left for the new listener to replace.
func SocketAccepts(path string) bool {
	dialer := net.Dialer{Timeout: 250 * time.Millisecond}
	conn, err := dialer.DialContext(context.Background(), "unix", path)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}
