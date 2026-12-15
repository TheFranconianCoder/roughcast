// Package control is the tiny command bus between the local CLI and an open recorder tab.
package control

import (
	"sync"
)

// Command is a recorder command broadcast to every listening tab.
type Command string

const (
	CommandStop   Command = "stop"
	CommandPause  Command = "pause"
	CommandResume Command = "resume"
)

// Hub fans commands out to connected SSE clients.
type Hub struct {
	mu          sync.Mutex
	subscribers map[chan Command]struct{}
}

// NewHub returns an empty hub.
func NewHub() *Hub {
	return &Hub{subscribers: make(map[chan Command]struct{})}
}

// Subscribe returns a channel and a function that removes it.
func (h *Hub) Subscribe() (<-chan Command, func()) {
	ch := make(chan Command, 8)
	h.mu.Lock()
	h.subscribers[ch] = struct{}{}
	h.mu.Unlock()

	remove := func() {
		h.mu.Lock()
		if _, ok := h.subscribers[ch]; ok {
			delete(h.subscribers, ch)
			close(ch)
		}
		h.mu.Unlock()
	}
	return ch, remove
}

// Broadcast sends a command to every subscriber. Slow subscribers are skipped: a recorder that
// cannot keep up with a stop command is already broken; blocking the CLI helps nobody.
func (h *Hub) Broadcast(command Command) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.subscribers {
		select {
		case ch <- command:
		default:
		}
	}
}
