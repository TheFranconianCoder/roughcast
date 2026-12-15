// Command roughcast runs the local recording library and editor.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/TheFranconianCoder/roughcast/internal/api"
	"github.com/TheFranconianCoder/roughcast/internal/app"
	"github.com/TheFranconianCoder/roughcast/internal/control"
	"github.com/TheFranconianCoder/roughcast/internal/portier"
	"github.com/TheFranconianCoder/roughcast/internal/takes"
	"github.com/TheFranconianCoder/roughcast/internal/tts"
	"github.com/TheFranconianCoder/roughcast/internal/version"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			os.Exit(0)
		}
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return runServe(nil)
	}
	switch args[0] {
	case "app", "serve":
		return runServe(args[1:])
	case "ctl":
		cfg, err := app.ParseControlConfig(args[1:])
		if err != nil {
			return err
		}
		return app.RunControl(cfg)
	case "install":
		return runInstall(args[1:])
	case "uninstall":
		return runUninstall(args[1:])
	case "status":
		return runStatus(args[1:])
	case "restart":
		return runRestart(args[1:])
	case "version", "-version", "--version":
		fmt.Println(version.Full())
		return nil
	case "help", "-h", "--help":
		usage()
		return nil
	default:
		if strings.HasPrefix(args[0], "-") {
			return runServe(args)
		}
		usage()
		return fmt.Errorf("unknown command %q", args[0])
	}
}

func usage() {
	fmt.Fprint(os.Stderr, `roughcast — a local-first screencast recorder with an annotation editor

Usage:
  roughcast [flags]                  start the server and the tray
  roughcast app [flags]              same as serve
  roughcast serve [flags]            explicit server form
  roughcast ctl stop|pause|resume [--data-dir DIR]
                                     control an already running server
  roughcast install [flags]          register with Portier (requires portier)
  roughcast uninstall [flags]        remove the Portier registration
  roughcast status [flags]           show the Portier registration
  roughcast restart [flags]          restart the Portier-managed instance
  roughcast version                  print the version
  roughcast help                     print this help

Server flags:
  --addr HOST:PORT                   listen address (default 127.0.0.1:47801)
  --socket PATH                      listen on a Unix socket (Portier mode; headless)
  --data-dir DIR                     data directory
  --ffmpeg PATH                      ffmpeg binary for MP4 export and voiceover
  --headless                         no tray, no browser
  --no-open                          keep the tray, do not open a browser
  --version                          print the version
  --tts PATH, --tts-model PATH, --tts-voice NAME, --tts-data DIR
  --tts-provider local|assemblyai, --tts-language LANG
  --assemblyai-api-key KEY, --assemblyai-region us|eu

Portier commands are optional and require the portier CLI on PATH.
Run 'roughcast install --help' for their flags.
`)
}

func runInstall(args []string) error {
	fs := flag.NewFlagSet("install", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	name := fs.String("name", "roughcast", "portier registration name")
	dataDir := fs.String("data-dir", app.DefaultDataDir(), "data directory")
	mode := fs.String("mode", "lazy", "lazy or eager")
	mise := fs.Bool("mise", false, "run through mise exec")
	miseTool := fs.String("mise-tool", "", "mise tool/executable name")
	miseDir := fs.String("mise-dir", "", "mise config directory")
	miseBin := fs.String("mise-bin", "", "mise binary")
	noOpen := fs.Bool("no-open", false, "do not open the URL after registration")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *mode != "lazy" && *mode != "eager" {
		return fmt.Errorf("mode must be lazy or eager")
	}
	data, err := filepath.Abs(*dataDir)
	if err != nil {
		return err
	}
	if info, readErr := app.ReadControlInfo(data); readErr == nil && info.Socket == "" && app.IsRunning(data) {
		return errors.New("roughcast is running standalone; close the window and quit the tray, then install again")
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if !*mise && portier.IsVersionedPath(exe) {
		fmt.Fprintln(os.Stderr, "warning: this binary lives in a versioned mise path; use --mise so updates follow")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	status, state, err := portier.Register(ctx, portier.RegisterConfig{
		DataDir:  data,
		Name:     *name,
		Mode:     *mode,
		Exe:      exe,
		Mise:     *mise,
		MiseTool: *miseTool,
		MiseDir:  *miseDir,
		MiseBin:  *miseBin,
		Open:     !*noOpen,
	})
	if err != nil {
		return err
	}
	fmt.Printf("roughcast registered as %q\n  origin: %s\n  state:  %s\n", state.Name, state.Origin, status.State)
	if status.Runner == "mise" {
		fmt.Printf("  runner: mise (%s)\n", status.MiseTool)
	}
	return nil
}

func runUninstall(args []string) error {
	fs := flag.NewFlagSet("uninstall", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	name := fs.String("name", "", "portier registration name (default: stored or roughcast)")
	dataDir := fs.String("data-dir", app.DefaultDataDir(), "data directory")
	if err := fs.Parse(args); err != nil {
		return err
	}
	data, err := filepath.Abs(*dataDir)
	if err != nil {
		return err
	}
	registered := *name
	if state, readErr := portier.ReadState(data); readErr == nil {
		if registered == "" {
			registered = state.Name
		}
	}
	if registered == "" {
		registered = "roughcast"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := portier.Unregister(ctx, registered); err != nil {
		return err
	}
	if err := portier.RemoveState(data); err != nil {
		return err
	}
	fmt.Printf("roughcast unregistered as %q\n", registered)
	return nil
}

func runStatus(args []string) error {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	name := fs.String("name", "", "portier registration name (default: stored or roughcast)")
	dataDir := fs.String("data-dir", app.DefaultDataDir(), "data directory")
	if err := fs.Parse(args); err != nil {
		return err
	}
	data, err := filepath.Abs(*dataDir)
	if err != nil {
		return err
	}
	registered := *name
	if state, readErr := portier.ReadState(data); readErr == nil {
		if registered == "" {
			registered = state.Name
		}
	}
	if registered == "" {
		registered = "roughcast"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	status, err := portier.Status(ctx, registered)
	if err != nil {
		fmt.Printf("roughcast: %v\n", err)
		return nil
	}
	fmt.Printf("roughcast registered as %q\n", status.Name)
	fmt.Printf("  origin: %s\n", status.Origin)
	fmt.Printf("  state:  %s\n", status.State)
	fmt.Printf("  mode:   %s\n", status.Mode)
	if status.Runner == "mise" {
		fmt.Printf("  runner: mise (%s", status.MiseTool)
		if status.MiseDir != "" {
			fmt.Printf(" in %s", status.MiseDir)
		}
		fmt.Println(")")
	}
	if status.AppVersion != "" {
		fmt.Printf("  app:    %s\n", status.AppVersion)
		if status.AppVersion != version.String() {
			fmt.Printf("  update: binary is %s; run `roughcast restart` when idle\n", version.String())
		}
	}
	if status.LastError != "" {
		fmt.Printf("  error:  %s\n", status.LastError)
	}
	if local, localErr := app.Status(data); localErr == nil {
		fmt.Printf("  local:  %s (busy=%v)\n", local.Lifecycle, local.Busy)
	}
	return nil
}

func runRestart(args []string) error {
	fs := flag.NewFlagSet("restart", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	name := fs.String("name", "", "portier registration name (default: stored or roughcast)")
	dataDir := fs.String("data-dir", app.DefaultDataDir(), "data directory")
	force := fs.Bool("force", false, "restart even while a recording is in progress")
	if err := fs.Parse(args); err != nil {
		return err
	}
	data, err := filepath.Abs(*dataDir)
	if err != nil {
		return err
	}
	registered := *name
	if state, readErr := portier.ReadState(data); readErr == nil {
		if registered == "" {
			registered = state.Name
		}
	}
	if registered == "" {
		registered = "roughcast"
	}
	if !*force {
		if local, localErr := app.Status(data); localErr == nil && local.Busy {
			return errors.New("a recording is in progress; stop it first or use --force")
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := portier.Restart(ctx, registered); err != nil {
		return err
	}
	fmt.Printf("roughcast restarted as %q\n", registered)
	return nil
}

func runServe(args []string) error {
	cfg, err := app.ParseServeConfig(args)
	if err != nil {
		return err
	}
	if cfg.ShowVersion {
		fmt.Println(version.Full())
		return nil
	}

	if err := os.MkdirAll(cfg.DataDir, 0o755); err != nil {
		return fmt.Errorf("create data directory: %w", err)
	}
	store, err := takes.Open(cfg.DataDir)
	if err != nil {
		return err
	}
	defer store.Close() //nolint:errcheck

	recovered, err := store.Recover(context.Background())
	if err != nil {
		log.Printf("recover interrupted takes: %v", err)
	} else if recovered > 0 {
		log.Printf("recovered %d interrupted take(s) as partial", recovered)
	}

	token, err := app.EnsureToken(cfg.DataDir)
	if err != nil {
		return err
	}

	hub := control.NewHub()
	srv := api.New(store, hub, token)
	srv.Version = version.String()
	srv.FFmpegPath = cfg.FFmpeg
	srv.DataDir = cfg.DataDir
	synthesizer, ttsErr := tts.Detect(tts.Config{
		Binary:     cfg.TTS,
		Model:      cfg.TTSModel,
		Voice:      cfg.TTSVoice,
		DataDir:    cfg.TTSData,
		FFmpegPath: cfg.FFmpeg,
		CacheDir:   filepath.Join(cfg.DataDir, "voice"),
		Provider:   cfg.TTSProvider,
		APIKey:     cfg.AssemblyAIKey,
		Region:     cfg.AssemblyAIRegion,
		Language:   cfg.TTSLanguage,
	})
	srv.TTS = synthesizer
	if ttsErr != nil {
		srv.TTSError = ttsErr.Error()
	}
	srv.OuterOrigin = strings.TrimSpace(os.Getenv("PORTIER_ORIGIN"))
	if srv.OuterOrigin != "" {
		log.Printf("portier origin: %s", srv.OuterOrigin)
	}
	srv.TempDir = filepath.Join(cfg.DataDir, "tmp")
	if err := os.MkdirAll(srv.TempDir, 0o755); err != nil {
		return fmt.Errorf("create export temp directory: %w", err)
	}
	if cfg.FFmpeg != "" {
		log.Printf("ffmpeg found at %s: MP4 export and voiceover are available", cfg.FFmpeg)
	} else {
		log.Printf("ffmpeg not found: MP4 export and voiceover export are disabled, WebM duration is fixed natively")
	}
	if srv.TTS != nil && srv.TTS.Available() {
		if srv.TTS.Provider() == "assemblyai" {
			log.Printf("text-to-speech provider: assemblyai (%s), region: %s, language: %s, voice: %s", srv.TTS.Binary(), srv.TTS.Region(), srv.TTS.Language(), srv.TTS.DefaultVoice())
		} else {
			log.Printf("text-to-speech engine: %s (%s), model: %s", srv.TTS.Engine(), srv.TTS.Binary(), srv.TTS.Model())
		}
	} else {
		log.Printf("voiceover disabled: %s", srv.TTSError)
	}

	var listener net.Listener
	var url string
	var lc net.ListenConfig
	if cfg.Socket != "" {
		_ = os.Remove(cfg.Socket)
		if err := os.MkdirAll(filepath.Dir(cfg.Socket), 0o700); err != nil {
			return fmt.Errorf("create socket directory: %w", err)
		}
		listener, err = lc.Listen(context.Background(), "unix", cfg.Socket)
		if err != nil {
			return fmt.Errorf("listen on %s: %w", cfg.Socket, err)
		}
		_ = os.Chmod(cfg.Socket, 0o600)
		url = "unix:" + cfg.Socket
	} else {
		listener, err = lc.Listen(context.Background(), "tcp", cfg.Addr)
		if err != nil {
			return fmt.Errorf("listen on %s: %w", cfg.Addr, err)
		}
		addr := listener.Addr().String()
		urlAddr := addr
		if host, port, splitErr := net.SplitHostPort(addr); splitErr == nil {
			if host == "" || host == "0.0.0.0" || host == "::" || host == "[::]" {
				urlAddr = net.JoinHostPort("127.0.0.1", port)
			}
		}
		url = "http://" + urlAddr
	}

	controlPath := filepath.Join(cfg.DataDir, "control.json")
	if err := app.WriteControlInfo(cfg.DataDir, app.ControlInfo{Addr: url, Socket: cfg.Socket, Token: token}); err != nil {
		return err
	}
	defer func() {
		_ = os.Remove(controlPath)
	}()

	httpServer := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}

	log.Printf("roughcast %s on %s (data: %s)", version.Full(), url, cfg.DataDir)
	if cfg.Socket == "" {
		log.Printf("stop a recording with: %s ctl stop", filepath.Base(os.Args[0]))
	}

	quit := make(chan struct{})
	var quitOnce sync.Once
	requestQuit := func() {
		quitOnce.Do(func() { close(quit) })
	}
	srv.Quit = requestQuit

	if cfg.OpenBrowser {
		if err := app.OpenBrowser(url); err != nil {
			log.Printf("open browser: %v (open %s manually)", err, url)
		}
	}

	serverErr := make(chan error, 1)
	go func() {
		serverErr <- httpServer.Serve(listener)
	}()

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)
	go func() {
		select {
		case sig := <-signals:
			log.Printf("shutting down on %s", sig)
			requestQuit()
		case <-quit:
		}
	}()

	var serveErr error
	var serveErrMu sync.Mutex
	go func() {
		err := <-serverErr
		if errors.Is(err, http.ErrServerClosed) {
			return
		}
		serveErrMu.Lock()
		serveErr = err
		serveErrMu.Unlock()
		log.Printf("server stopped: %v", err)
		requestQuit()
	}()

	shutdown := func() error {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return httpServer.Shutdown(ctx)
	}

	serveResult := func() error {
		serveErrMu.Lock()
		defer serveErrMu.Unlock()
		if serveErr != nil {
			return fmt.Errorf("serve: %w", serveErr)
		}
		return nil
	}

	if cfg.Tray {
		tray := app.NewTray(url, func() {
			hub.Broadcast(control.CommandStop)
			log.Printf("recording stop sent from the tray")
		}, requestQuit)
		tray.Show()
		log.Printf("tray active: open, stop a recording, or quit from its menu")
		done := make(chan struct{})
		go func() {
			<-quit
			if err := shutdown(); err != nil {
				log.Printf("shutdown: %v", err)
			}
			tray.Remove()
			close(done)
		}()
		if err := tray.Run(); err != nil {
			// The desktop may have stopped the tray (session end, shell restart). Keep serving and
			// fall back to the signal handler instead of taking the process down with it.
			log.Printf("tray stopped: %v (continuing without it)", err)
		}
		<-done
		return serveResult()
	}

	<-quit
	if err := shutdown(); err != nil {
		return fmt.Errorf("shutdown: %w", err)
	}
	return serveResult()
}
