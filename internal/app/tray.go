// Package app owns the optional desktop shell: a system tray icon that opens the local UI, sends
// recorder commands and owns the quit action. The UI remains the PWA in the browser.
package app

import (
	_ "embed"
	"log"

	"github.com/TheFranconianCoder/roughcast/internal/version"
	"github.com/gogpu/systray"
)

// trayIconPNG is the Roughcast pictogram on its squircle, rendered to 32x32 from
// web/icons/pictogram.svg by web/scripts/render-icons.mjs.
//
//go:embed icon.png
var trayIconPNG []byte

// Tray wraps the platform tray icon. Run must be called from the main goroutine.
type Tray struct {
	inner *systray.SystemTray
}

// NewTray builds the tray without showing it. onStop receives the recorder stop command; onQuit
// is called when the user chooses Quit.
func NewTray(url string, onStop, onQuit func()) *Tray {
	open := func() {
		if err := OpenBrowser(url); err != nil {
			log.Printf("open browser from tray: %v (open %s manually)", err, url)
		}
	}

	menu := systray.NewMenu()
	menu.Add("Open Roughcast", open)
	menu.Add("Stop recording", onStop)
	menu.AddSeparator()
	menu.Add("Quit Roughcast", onQuit)

	inner := systray.New()
	inner.SetIcon(trayIconPNG).
		SetTooltip("Roughcast " + version.String()).
		SetMenu(menu).
		OnClick(open)
	return &Tray{inner: inner}
}

// Show makes the icon visible.
func (t *Tray) Show() { t.inner.Show() }

// Run pumps the platform message loop until Remove is called.
func (t *Tray) Run() error { return t.inner.Run() }

// Remove hides the icon and releases its platform resources. It is safe to call from another
// goroutine; it also unblocks Run.
func (t *Tray) Remove() { t.inner.Remove() }
