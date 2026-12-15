package api

import (
	"bytes"
	"encoding/binary"
	"io"
	"math"
	"net/http"
	"strings"
	"testing"
)

func exportWebM() []byte {
	return []byte{
		0x1A, 0x45, 0xDF, 0xA3, 0x80, // EBML header
		0x18, 0x53, 0x80, 0x67, 0xFF, // Segment with unknown size
		0x15, 0x49, 0xA9, 0x66, 0x87, // Info, 7 bytes
		0x2A, 0xD7, 0xB1, 0x83, 0x0F, 0x42, 0x40, // TimestampScale
		0x1F, 0x43, 0xB6, 0x75, 0x84, 0x01, 0x02, 0x03, 0x04, // Cluster
	}
}

func TestExportNativeWebMDuration(t *testing.T) {
	env := newTestEnv(t)
	input := exportWebM()
	res := env.do(t, http.MethodPost, "/api/v1/export?format=webm&durationMs=1500", input, map[string]string{
		"Content-Type": "video/webm",
	})
	if res.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("status = %d: %s", res.StatusCode, body)
	}
	if got := res.Header.Get("Content-Type"); got != "video/webm" {
		t.Fatalf("content type = %q", got)
	}
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	if len(body) != len(input)+11 {
		t.Fatalf("length = %d, want %d", len(body), len(input)+11)
	}
	index := bytes.Index(body, []byte{0x44, 0x89, 0x88})
	if index < 0 || index+11 > len(body) {
		t.Fatalf("duration element missing")
	}
	ticks := math.Float64frombits(binary.BigEndian.Uint64(body[index+3 : index+11]))
	if math.Abs(ticks-1500) > 0.01 {
		t.Fatalf("duration ticks = %v", ticks)
	}
}

func TestExportMP4RequiresFFmpeg(t *testing.T) {
	env := newTestEnv(t)
	res := env.do(t, http.MethodPost, "/api/v1/export?format=mp4", exportWebM(), map[string]string{
		"Content-Type": "video/webm",
	})
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("status = %d", res.StatusCode)
	}
}

func TestExportRejectsUnknownFormat(t *testing.T) {
	env := newTestEnv(t)
	res := env.do(t, http.MethodPost, "/api/v1/export?format=avi", exportWebM(), nil)
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d", res.StatusCode)
	}
}

func TestSystemReportsExportFormats(t *testing.T) {
	env := newTestEnv(t)
	res := env.do(t, http.MethodGet, "/api/v1/system", nil, nil)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", res.StatusCode)
	}
	system := decode[map[string]any](t, res)
	if system["ffmpeg"] != false {
		t.Fatalf("ffmpeg = %v", system["ffmpeg"])
	}
	formats, ok := system["exportFormats"].([]any)
	if !ok || len(formats) != 1 || formats[0] != "webm" {
		t.Fatalf("formats = %v", system["exportFormats"])
	}
}

func TestParseCutRanges(t *testing.T) {
	cuts, err := parseCutRanges("1000-2000,1500-2500,5000-9000", 6000)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	want := []cutRange{{startMS: 1000, endMS: 2500}, {startMS: 5000, endMS: 6000}}
	if len(cuts) != len(want) {
		t.Fatalf("cuts = %+v", cuts)
	}
	for index := range want {
		if cuts[index] != want[index] {
			t.Fatalf("cut %d = %+v, want %+v", index, cuts[index], want[index])
		}
	}
	if _, err := parseCutRanges("2000-1000", 6000); err == nil {
		t.Fatalf("reversed cut accepted")
	}
	if _, err := parseCutRanges("0-1000", 0); err == nil {
		t.Fatalf("cut without duration accepted")
	}
}

func TestKeptRanges(t *testing.T) {
	kept := keptRanges([]cutRange{{startMS: 2000, endMS: 3000}}, 5000)
	if len(kept) != 2 || kept[0] != (cutRange{0, 2000}) || kept[1] != (cutRange{3000, 5000}) {
		t.Fatalf("kept = %+v", kept)
	}
}

func TestExportCutsRequireFFmpeg(t *testing.T) {
	env := newTestEnv(t)
	res := env.do(t, http.MethodPost, "/api/v1/export?format=webm&durationMs=5000&cuts=1000-2000", exportWebM(), map[string]string{
		"Content-Type": "video/webm",
	})
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("status = %d", res.StatusCode)
	}
}

func TestVoiceFilterWithAndWithoutCuts(t *testing.T) {
	job := &voiceJob{
		DurationMS: 3000,
		Segments: []voiceJobSegment{
			{Path: "/tmp/one.wav", StartMS: 500, DurationMS: 1000, Volume: 0.8},
			{Path: "/tmp/two.wav", StartMS: 2000, DurationMS: 900, Volume: 1},
		},
	}
	noCuts := voiceFilter(job, nil, 4000)
	for _, want := range []string{"adelay=500:all=1", "adelay=2000:all=1", "amix=inputs=2", "atrim=0:4.000", "[aout]"} {
		if !strings.Contains(noCuts, want) {
			t.Fatalf("voice filter misses %q: %s", want, noCuts)
		}
	}
	withCuts := voiceFilter(job, []cutRange{{startMS: 1000, endMS: 2000}}, 4000)
	for _, want := range []string{"[s0]atrim=start=0.000:end=1.000", "[s1]atrim=start=2.000:end=4.000", "concat=n=2:v=0:a=1[aout]"} {
		if !strings.Contains(withCuts, want) {
			t.Fatalf("cut voice filter misses %q: %s", want, withCuts)
		}
	}
}
