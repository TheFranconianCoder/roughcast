// Command roughcast runs the local recording library and editor.
package main

import (
	"context"
	"errors"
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

	"github.com/spf13/cobra"

	"github.com/TheFranconianCoder/roughcast/internal/api"
	"github.com/TheFranconianCoder/roughcast/internal/app"
	"github.com/TheFranconianCoder/roughcast/internal/control"
	"github.com/TheFranconianCoder/roughcast/internal/portier"
	"github.com/TheFranconianCoder/roughcast/internal/takes"
	"github.com/TheFranconianCoder/roughcast/internal/tts"
	"github.com/TheFranconianCoder/roughcast/internal/version"
)

func main() {
	root := newRootCmd()
	root.SetArgs(normalizeFlags(os.Args[1:]))
	if err := root.Execute(); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func newRootCmd() *cobra.Command {
	root := &cobra.Command{
		Use:           "roughcast",
		Short:         "Local screencast recorder with an annotation editor",
		Long:          "Roughcast records a browser window or monitor locally and opens a canvas-based editor for cuts, zooms, annotations and click rings.",
		Args:          cobra.NoArgs,
		SilenceUsage:  true,
		SilenceErrors: true,
		CompletionOptions: cobra.CompletionOptions{
			DisableDefaultCmd: true,
		},
	}
	flags := addServeFlags(root)
	root.RunE = func(cmd *cobra.Command, args []string) error {
		return flags.run(cmd)
	}
	root.AddCommand(
		serveCmd(),
		ctlCmd(),
		installCmd(),
		uninstallCmd(),
		statusCmd(),
		restartCmd(),
		versionCmd(),
	)
	return root
}

func versionCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "version",
		Short: "Print the version",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			_, err := fmt.Fprintln(cmd.OutOrStdout(), version.Full())
			return err
		},
	}
}

type serveFlags struct {
	cfg         app.ServeConfig
	noOpen      bool
	headless    bool
	showVersion bool
}

func addServeFlags(cmd *cobra.Command) *serveFlags {
	v := &serveFlags{cfg: app.DefaultServeConfig()}
	f := cmd.Flags()
	f.StringVar(&v.cfg.Addr, "addr", v.cfg.Addr, "listen address (loopback by default)")
	f.StringVar(&v.cfg.Socket, "socket", "", "listen on a Unix domain socket (Portier mode)")
	f.StringVar(&v.cfg.DataDir, "data-dir", v.cfg.DataDir, "data directory")
	f.StringVar(&v.cfg.FFmpeg, "ffmpeg", envOr("ROUGHCAST_FFMPEG", ""), "ffmpeg binary for MP4 export and voiceover (optional)")
	f.StringVar(&v.cfg.TTS, "tts", envOr("ROUGHCAST_TTS", ""), "local text-to-speech binary (espeak-ng, espeak, piper or say)")
	f.StringVar(&v.cfg.TTSModel, "tts-model", envOr("ROUGHCAST_TTS_MODEL", ""), "Piper voice model (.onnx)")
	f.StringVar(&v.cfg.TTSVoice, "tts-voice", envOr("ROUGHCAST_TTS_VOICE", ""), "default text-to-speech voice")
	f.StringVar(&v.cfg.TTSData, "tts-data", envOr("ROUGHCAST_TTS_DATA", ""), "eSpeak data directory for a bundled engine")
	f.StringVar(&v.cfg.TTSProvider, "tts-provider", envOr("ROUGHCAST_TTS_PROVIDER", "local"), "text-to-speech provider: local or assemblyai")
	f.StringVar(&v.cfg.TTSLanguage, "tts-language", envOr("ROUGHCAST_TTS_LANGUAGE", "english"), "AssemblyAI language (english, german, spanish, french, portuguese, italian)")
	f.StringVar(&v.cfg.AssemblyAIKey, "assemblyai-api-key", envOr("ASSEMBLYAI_API_KEY", ""), "AssemblyAI API key (optional; the key stays on the server)")
	f.StringVar(&v.cfg.AssemblyAIRegion, "assemblyai-region", envOr("ROUGHCAST_ASSEMBLYAI_REGION", "eu"), "AssemblyAI region: us or eu")
	f.BoolVar(&v.noOpen, "no-open", false, "do not open a browser")
	f.BoolVar(&v.headless, "headless", false, "run without the tray and without opening a browser")
	f.BoolVar(&v.showVersion, "version", false, "print the version and exit")
	return v
}

func (v *serveFlags) run(cmd *cobra.Command) error {
	if v.showVersion {
		_, err := fmt.Fprintln(cmd.OutOrStdout(), version.Full())
		return err
	}
	cfg, err := app.FinalizeServeConfig(v.cfg, cmd.Flags().Changed("addr"), v.noOpen, v.headless)
	if err != nil {
		return err
	}
	return runServe(cfg)
}

func serveCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:     "serve",
		Aliases: []string{"app"},
		Short:   "Start the server and the tray",
		Args:    cobra.NoArgs,
	}
	flags := addServeFlags(cmd)
	cmd.RunE = func(cmd *cobra.Command, args []string) error {
		return flags.run(cmd)
	}
	return cmd
}

func ctlCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "ctl",
		Short: "Control an already running server",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return errors.New("usage: roughcast ctl stop|pause|resume")
		},
	}
	for _, name := range []string{"stop", "pause", "resume"} {
		name := name
		dataDir := app.DefaultControlDataDir()
		sub := &cobra.Command{
			Use:   name,
			Short: "Send " + name + " to the running server",
			Args:  cobra.NoArgs,
			RunE: func(cmd *cobra.Command, args []string) error {
				cfg, err := app.NewControlConfig(name, dataDir)
				if err != nil {
					return err
				}
				return app.RunControl(cfg)
			},
		}
		sub.Flags().StringVar(&dataDir, "data-dir", dataDir, "data directory")
		cmd.AddCommand(sub)
	}
	return cmd
}

type installOptions struct {
	name     string
	dataDir  string
	mode     string
	mise     bool
	miseTool string
	miseDir  string
	miseBin  string
	noOpen   bool
}

func installCmd() *cobra.Command {
	opts := installOptions{}
	cmd := &cobra.Command{
		Use:   "install",
		Short: "Register with Portier (requires portier)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return runInstall(opts)
		},
	}
	f := cmd.Flags()
	f.StringVar(&opts.name, "name", "roughcast", "portier registration name")
	f.StringVar(&opts.dataDir, "data-dir", app.DefaultDataDir(), "data directory")
	f.StringVar(&opts.mode, "mode", "lazy", "lazy or eager")
	f.BoolVar(&opts.mise, "mise", false, "run through mise exec")
	f.StringVar(&opts.miseTool, "mise-tool", "", "mise tool/executable name")
	f.StringVar(&opts.miseDir, "mise-dir", "", "mise config directory")
	f.StringVar(&opts.miseBin, "mise-bin", "", "mise binary")
	f.BoolVar(&opts.noOpen, "no-open", false, "do not open the URL after registration")
	return cmd
}

func runInstall(opts installOptions) error {
	if opts.mode != "lazy" && opts.mode != "eager" {
		return fmt.Errorf("mode must be lazy or eager")
	}
	data, err := filepath.Abs(opts.dataDir)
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
	if !opts.mise && portier.IsVersionedPath(exe) {
		fmt.Fprintln(os.Stderr, "warning: this binary lives in a versioned mise path; use --mise so updates follow")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	status, state, err := portier.Register(ctx, portier.RegisterConfig{
		DataDir:  data,
		Name:     opts.name,
		Mode:     opts.mode,
		Exe:      exe,
		Mise:     opts.mise,
		MiseTool: opts.miseTool,
		MiseDir:  opts.miseDir,
		MiseBin:  opts.miseBin,
		Open:     !opts.noOpen,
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

type uninstallOptions struct {
	name    string
	dataDir string
}

func uninstallCmd() *cobra.Command {
	opts := uninstallOptions{}
	cmd := &cobra.Command{
		Use:   "uninstall",
		Short: "Remove the Portier registration",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return runUninstall(opts)
		},
	}
	cmd.Flags().StringVar(&opts.name, "name", "", "portier registration name (default: stored or roughcast)")
	cmd.Flags().StringVar(&opts.dataDir, "data-dir", app.DefaultDataDir(), "data directory")
	return cmd
}

func runUninstall(opts uninstallOptions) error {
	data, err := filepath.Abs(opts.dataDir)
	if err != nil {
		return err
	}
	registered := opts.name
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

type statusOptions struct {
	name    string
	dataDir string
}

func statusCmd() *cobra.Command {
	opts := statusOptions{}
	cmd := &cobra.Command{
		Use:   "status",
		Short: "Show the Portier registration",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return runStatus(opts)
		},
	}
	cmd.Flags().StringVar(&opts.name, "name", "", "portier registration name (default: stored or roughcast)")
	cmd.Flags().StringVar(&opts.dataDir, "data-dir", app.DefaultDataDir(), "data directory")
	return cmd
}

func runStatus(opts statusOptions) error {
	data, err := filepath.Abs(opts.dataDir)
	if err != nil {
		return err
	}
	registered := opts.name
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

type restartOptions struct {
	name    string
	dataDir string
	force   bool
}

func restartCmd() *cobra.Command {
	opts := restartOptions{}
	cmd := &cobra.Command{
		Use:   "restart",
		Short: "Restart the Portier-managed instance",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return runRestart(opts)
		},
	}
	cmd.Flags().StringVar(&opts.name, "name", "", "portier registration name (default: stored or roughcast)")
	cmd.Flags().StringVar(&opts.dataDir, "data-dir", app.DefaultDataDir(), "data directory")
	cmd.Flags().BoolVar(&opts.force, "force", false, "restart even while a recording is in progress")
	return cmd
}

func runRestart(opts restartOptions) error {
	data, err := filepath.Abs(opts.dataDir)
	if err != nil {
		return err
	}
	registered := opts.name
	if state, readErr := portier.ReadState(data); readErr == nil {
		if registered == "" {
			registered = state.Name
		}
	}
	if registered == "" {
		registered = "roughcast"
	}
	if !opts.force {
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

// normalizeFlags accepts the single-dash long flags used before the Cobra
// migration. Standard flag treated -config and --config alike; pflag does not.
func normalizeFlags(args []string) []string {
	out := make([]string, len(args))
	copy(out, args)
	for i := range out {
		arg := out[i]
		if arg == "--" {
			break
		}
		if len(arg) > 2 && arg[0] == '-' && arg[1] != '-' && isASCIILetter(arg[1]) {
			out[i] = "-" + arg
		}
	}
	return out
}

func isASCIILetter(b byte) bool {
	return b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func runServe(cfg app.ServeConfig) error {
	if cfg.Socket != "" {
		lock, err := app.AcquireInstanceLock(cfg.Socket + ".lock")
		if err != nil {
			if errors.Is(err, app.ErrInstanceLocked) {
				return fmt.Errorf("socket %s is already in use: %w", cfg.Socket, err)
			}
			return fmt.Errorf("lock socket %s: %w", cfg.Socket, err)
		}
		defer lock.Release()
		if app.SocketAccepts(cfg.Socket) {
			return fmt.Errorf("socket %s is already in use by another roughcast instance", cfg.Socket)
		}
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
