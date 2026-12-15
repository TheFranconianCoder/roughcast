package api

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"sort"
	"strconv"
	"strings"

	"github.com/TheFranconianCoder/roughcast/internal/webm"
)

type cutRange struct {
	startMS int64
	endMS   int64
}

func parseCutRanges(raw string, durationMS int64) ([]cutRange, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	if durationMS <= 0 {
		return nil, errors.New("durationMs is required for cut outs")
	}
	ranges := make([]cutRange, 0, 4)
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		bounds := strings.SplitN(part, "-", 2)
		if len(bounds) != 2 {
			return nil, fmt.Errorf("invalid cut range %q", part)
		}
		start, startErr := strconv.ParseInt(strings.TrimSpace(bounds[0]), 10, 64)
		end, endErr := strconv.ParseInt(strings.TrimSpace(bounds[1]), 10, 64)
		if startErr != nil || endErr != nil || end <= start {
			return nil, fmt.Errorf("invalid cut range %q", part)
		}
		if start < 0 {
			start = 0
		}
		if end > durationMS {
			end = durationMS
		}
		if end > start+1 {
			ranges = append(ranges, cutRange{startMS: start, endMS: end})
		}
	}
	sort.Slice(ranges, func(i, j int) bool { return ranges[i].startMS < ranges[j].startMS })
	merged := make([]cutRange, 0, len(ranges))
	for _, cut := range ranges {
		last := len(merged) - 1
		if last >= 0 && cut.startMS <= merged[last].endMS+1 {
			if cut.endMS > merged[last].endMS {
				merged[last].endMS = cut.endMS
			}
		} else {
			merged = append(merged, cut)
		}
	}
	return merged, nil
}

func keptRanges(cuts []cutRange, totalMS int64) []cutRange {
	kept := make([]cutRange, 0, len(cuts)+1)
	cursor := int64(0)
	for _, cut := range cuts {
		if cut.startMS > cursor {
			kept = append(kept, cutRange{startMS: cursor, endMS: cut.startMS})
		}
		if cut.endMS > cursor {
			cursor = cut.endMS
		}
	}
	if cursor < totalMS {
		kept = append(kept, cutRange{startMS: cursor, endMS: totalMS})
	}
	return kept
}

func seconds(ms int64) string {
	return strconv.FormatFloat(float64(ms)/1000, 'f', 3, 64)
}

func cutFilter(kept []cutRange, encodeMP4 bool) string {
	var graph strings.Builder
	for index, part := range kept {
		if index > 0 {
			graph.WriteString(";")
		}
		fmt.Fprintf(&graph, "[0:v]trim=start=%s:end=%s,setpts=PTS-STARTPTS[v%d]", seconds(part.startMS), seconds(part.endMS), index)
	}
	graph.WriteString(";")
	for index := range kept {
		fmt.Fprintf(&graph, "[v%d]", index)
	}
	fmt.Fprintf(&graph, "concat=n=%d:v=1:a=0[cat]", len(kept))
	if encodeMP4 {
		graph.WriteString(";[cat]scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=auto:out_range=tv,format=yuv420p[vout]")
	}
	return graph.String()
}

func webmCRF(quality string) string {
	switch quality {
	case "standard":
		return "34"
	case "maximum":
		return "24"
	default:
		return "28"
	}
}

// exportMedia turns a browser WebM export into a finished file. WebM is repaired natively when
// ffmpeg is missing; MP4 requires the optional ffmpeg binary.
func (s *Server) exportMedia(w http.ResponseWriter, r *http.Request) {
	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format == "" {
		format = "webm"
	}
	if format != "webm" && format != "mp4" {
		writeError(w, http.StatusBadRequest, "format must be webm or mp4")
		return
	}
	if format == "mp4" && s.FFmpegPath == "" {
		writeError(w, http.StatusConflict, "MP4 export needs ffmpeg on this machine. Install ffmpeg or export WebM.")
		return
	}

	durationMS, err := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get("durationMs")), 10, 64)
	if err != nil || durationMS < 0 {
		durationMS = 0
	}
	quality := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("quality")))
	cuts, cutErr := parseCutRanges(r.URL.Query().Get("cuts"), durationMS)
	if cutErr != nil {
		writeError(w, http.StatusBadRequest, cutErr.Error())
		return
	}
	if len(cuts) > 0 && s.FFmpegPath == "" {
		writeError(w, http.StatusConflict, "Cut outs need ffmpeg on this machine.")
		return
	}

	input, err := os.CreateTemp(s.TempDir, "export-*.webm")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not create the export file")
		return
	}
	inputPath := input.Name()
	defer os.Remove(inputPath) //nolint:errcheck

	written, copyErr := io.Copy(input, http.MaxBytesReader(w, r.Body, s.MaxExportBytes))
	closeErr := input.Close()
	if copyErr != nil {
		var maxErr *http.MaxBytesError
		if errors.As(copyErr, &maxErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "the export is too large")
			return
		}
		writeError(w, http.StatusBadRequest, "could not read the export")
		return
	}
	if closeErr != nil {
		writeError(w, http.StatusInternalServerError, "could not store the export")
		return
	}
	if written == 0 {
		writeError(w, http.StatusBadRequest, "the export is empty")
		return
	}

	voiceID := strings.TrimSpace(r.URL.Query().Get("voiceover"))
	var voice *voiceJob
	if voiceID != "" {
		if s.FFmpegPath == "" {
			writeError(w, http.StatusConflict, "Voiceover export needs ffmpeg on this machine.")
			return
		}
		if durationMS <= 0 {
			writeError(w, http.StatusBadRequest, "durationMs is required for a voiceover export")
			return
		}
		loaded, loadErr := s.loadVoiceJob(voiceID)
		if loadErr != nil {
			s.fail(w, loadErr)
			return
		}
		voice = &loaded
		defer s.removeVoiceJob(voiceID)
	}

	addVoiceInputs := func(args []string) []string {
		if voice != nil {
			for _, segment := range voice.Segments {
				args = append(args, "-i", segment.Path)
			}
		}
		return args
	}

	if format == "mp4" {
		args := addVoiceInputs([]string{"-i", inputPath})
		parts := make([]string, 0, 3)
		videoLabel := "[vout]"
		if len(cuts) > 0 {
			kept := keptRanges(cuts, durationMS)
			if len(kept) == 0 {
				writeError(w, http.StatusBadRequest, "the cut outs remove the whole export")
				return
			}
			parts = append(parts, cutFilter(kept, true))
		} else {
			parts = append(parts, "[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2:in_range=auto:out_range=tv,format=yuv420p[vout]")
		}
		audioLabel := ""
		if voice != nil {
			parts = append(parts, voiceFilter(voice, cuts, durationMS))
			audioLabel = "[aout]"
		}
		args = append(args, "-filter_complex", strings.Join(parts, ";"), "-map", videoLabel)
		if audioLabel != "" {
			args = append(args, "-map", audioLabel)
		}
		args = append(args,
			"-c:v", "libx264",
			"-preset", "medium",
			"-crf", mp4CRF(quality),
			"-pix_fmt", "yuv420p",
			"-color_range", "tv",
		)
		if audioLabel != "" {
			args = append(args, "-c:a", "aac", "-b:a", "160k")
		} else {
			args = append(args, "-an")
		}
		args = append(args, "-movflags", "+faststart", "-f", "mp4")
		output, runErr := s.runFFmpeg(r.Context(), "mp4", args)
		if runErr != nil {
			s.Logger.Printf("export mp4: %v", runErr)
			writeError(w, http.StatusInternalServerError, "ffmpeg could not create the MP4: "+runErr.Error())
			return
		}
		defer os.Remove(output) //nolint:errcheck
		s.serveExport(w, r, output, "video/mp4", "roughcast.mp4")
		return
	}

	if len(cuts) > 0 || voice != nil {
		args := addVoiceInputs([]string{"-i", inputPath})
		parts := make([]string, 0, 3)
		videoLabel := "0:v:0"
		if len(cuts) > 0 {
			kept := keptRanges(cuts, durationMS)
			if len(kept) == 0 {
				writeError(w, http.StatusBadRequest, "the cut outs remove the whole export")
				return
			}
			parts = append(parts, cutFilter(kept, false))
			videoLabel = "[cat]"
		}
		audioLabel := ""
		if voice != nil {
			parts = append(parts, voiceFilter(voice, cuts, durationMS))
			audioLabel = "[aout]"
		}
		if len(parts) > 0 {
			args = append(args, "-filter_complex", strings.Join(parts, ";"))
		}
		args = append(args, "-map", videoLabel)
		if audioLabel != "" {
			args = append(args, "-map", audioLabel)
		}
		if len(cuts) > 0 {
			args = append(args,
				"-c:v", "libvpx-vp9",
				"-b:v", "0",
				"-crf", webmCRF(quality),
				"-row-mt", "1",
				"-cpu-used", "4",
			)
		} else {
			args = append(args, "-c:v", "copy")
		}
		if audioLabel != "" {
			args = append(args, "-c:a", "libopus", "-b:a", "128k")
		} else {
			args = append(args, "-an")
		}
		args = append(args, "-f", "webm")
		output, runErr := s.runFFmpeg(r.Context(), "webm", args)
		if runErr != nil {
			s.Logger.Printf("export webm: %v", runErr)
			writeError(w, http.StatusInternalServerError, "ffmpeg could not create the WebM: "+runErr.Error())
			return
		}
		defer os.Remove(output) //nolint:errcheck
		s.serveExport(w, r, output, "video/webm", "roughcast.webm")
		return
	}

	if s.FFmpegPath != "" {
		output, runErr := s.runFFmpeg(r.Context(), "webm", []string{
			"-i", inputPath,
			"-map", "0:v:0",
			"-c", "copy",
			"-f", "webm",
		})
		if runErr != nil {
			s.Logger.Printf("export webm remux: %v", runErr)
			writeError(w, http.StatusInternalServerError, "ffmpeg could not remux the WebM: "+runErr.Error())
			return
		}
		defer os.Remove(output) //nolint:errcheck
		s.serveExport(w, r, output, "video/webm", "roughcast.webm")
		return
	}

	if durationMS <= 0 {
		writeError(w, http.StatusBadRequest, "durationMs is required for a native WebM export")
		return
	}
	if _, err := webm.PatchDurationFile(inputPath, durationMS); err != nil {
		s.Logger.Printf("export webm duration: %v", err)
		writeError(w, http.StatusInternalServerError, "could not write the WebM duration")
		return
	}
	s.serveExport(w, r, inputPath, "video/webm", "roughcast.webm")
}

func voiceFilter(job *voiceJob, cuts []cutRange, durationMS int64) string {
	var graph strings.Builder
	for index, segment := range job.Segments {
		if index > 0 {
			graph.WriteString(";")
		}
		volume := segment.Volume
		if volume <= 0 {
			volume = 1
		}
		if segment.OffsetMS > 0 {
			fmt.Fprintf(&graph, "[%d:a]aresample=48000,atrim=start=%s,asetpts=PTS-STARTPTS,adelay=%d:all=1,volume=%.3f[a%d]", index+1, seconds(segment.OffsetMS), segment.StartMS, volume, index)
		} else {
			fmt.Fprintf(&graph, "[%d:a]aresample=48000,adelay=%d:all=1,volume=%.3f[a%d]", index+1, segment.StartMS, volume, index)
		}
	}
	if len(job.Segments) == 1 {
		fmt.Fprintf(&graph, ";[a0]apad,atrim=0:%s,asetpts=PTS-STARTPTS[voice]", seconds(durationMS))
	} else {
		graph.WriteString(";")
		for index := range job.Segments {
			fmt.Fprintf(&graph, "[a%d]", index)
		}
		fmt.Fprintf(&graph, "amix=inputs=%d:duration=longest:normalize=0[mix];[mix]apad,atrim=0:%s,asetpts=PTS-STARTPTS[voice]", len(job.Segments), seconds(durationMS))
	}
	if len(cuts) == 0 {
		graph.WriteString(";[voice]anull[aout]")
		return graph.String()
	}
	kept := keptRanges(cuts, durationMS)
	if len(kept) == 1 {
		fmt.Fprintf(&graph, ";[voice]atrim=start=%s:end=%s,asetpts=PTS-STARTPTS[aout]", seconds(kept[0].startMS), seconds(kept[0].endMS))
		return graph.String()
	}
	graph.WriteString(";[voice]asplit=")
	graph.WriteString(strconv.Itoa(len(kept)))
	for index := range kept {
		fmt.Fprintf(&graph, "[s%d]", index)
	}
	graph.WriteString(";")
	for index, part := range kept {
		fmt.Fprintf(&graph, "[s%d]atrim=start=%s:end=%s,asetpts=PTS-STARTPTS[ak%d];", index, seconds(part.startMS), seconds(part.endMS), index)
	}
	for index := range kept {
		fmt.Fprintf(&graph, "[ak%d]", index)
	}
	fmt.Fprintf(&graph, "concat=n=%d:v=0:a=1[aout]", len(kept))
	return graph.String()
}

func mp4CRF(quality string) string {
	switch quality {
	case "standard":
		return "23"
	case "maximum":
		return "17"
	default:
		return "20"
	}
}

func (s *Server) runFFmpeg(ctx context.Context, extension string, args []string) (string, error) {
	output, err := os.CreateTemp(s.TempDir, "export-*."+extension)
	if err != nil {
		return "", err
	}
	outputPath := output.Name()
	if err := output.Close(); err != nil {
		_ = os.Remove(outputPath)
		return "", err
	}

	full := append([]string{"-hide_banner", "-loglevel", "error", "-y"}, args...)
	full = append(full, outputPath)
	command := exec.CommandContext(ctx, s.FFmpegPath, full...)
	var stderr bytes.Buffer
	command.Stderr = &stderr
	if err := command.Run(); err != nil {
		_ = os.Remove(outputPath)
		message := strings.TrimSpace(stderr.String())
		if len(message) > 500 {
			message = message[len(message)-500:]
		}
		if message == "" {
			message = err.Error()
		}
		return "", errors.New(message)
	}
	return outputPath, nil
}

func (s *Server) serveExport(w http.ResponseWriter, r *http.Request, path, contentType, name string) {
	file, err := os.Open(path)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not open the finished export")
		return
	}
	defer file.Close() //nolint:errcheck
	info, err := file.Stat()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the finished export")
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, name))
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
}
