package tts

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testWAV(dataSize uint32, byteRate uint32) []byte {
	data := make([]byte, 0, 44+dataSize)
	data = append(data, 'R', 'I', 'F', 'F')
	header := make([]byte, 4)
	binary.LittleEndian.PutUint32(header, 36+dataSize)
	data = append(data, header...)
	data = append(data, 'W', 'A', 'V', 'E')
	data = append(data, 'f', 'm', 't', ' ')
	binary.LittleEndian.PutUint32(header, 16)
	data = append(data, header...)
	fmtChunk := make([]byte, 16)
	binary.LittleEndian.PutUint16(fmtChunk[0:2], 1)
	binary.LittleEndian.PutUint16(fmtChunk[2:4], 1)
	binary.LittleEndian.PutUint32(fmtChunk[4:8], byteRate)
	binary.LittleEndian.PutUint32(fmtChunk[8:12], byteRate)
	binary.LittleEndian.PutUint16(fmtChunk[12:14], 1)
	binary.LittleEndian.PutUint16(fmtChunk[14:16], 8)
	data = append(data, fmtChunk...)
	data = append(data, 'd', 'a', 't', 'a')
	binary.LittleEndian.PutUint32(header, dataSize)
	data = append(data, header...)
	data = append(data, make([]byte, dataSize)...)
	return data
}

func TestWAVDuration(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "voice.wav")
	if err := os.WriteFile(path, testWAV(16000, 8000), 0o644); err != nil {
		t.Fatal(err)
	}
	duration, err := wavDuration(path)
	if err != nil {
		t.Fatalf("duration: %v", err)
	}
	if duration != 2000 {
		t.Fatalf("duration = %d, want 2000", duration)
	}
}

func TestDetectRejectsMissingBinary(t *testing.T) {
	synth, err := Detect(Config{Binary: "roughcast-no-such-tts", CacheDir: t.TempDir()})
	if err == nil || synth == nil || synth.Available() {
		t.Fatalf("expected a cached synthesizer with an error, got %+v / %v", synth, err)
	}
}

func fakePiper(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "piper")
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestDetectPiperRequiresModel(t *testing.T) {
	synth, err := Detect(Config{Binary: fakePiper(t), CacheDir: t.TempDir()})
	if err == nil || synth == nil || synth.Available() || !strings.Contains(err.Error(), "no voice model") {
		t.Fatalf("expected a model error, got %+v / %v", synth, err)
	}
}

func TestDetectPiperReportsMissingModelFile(t *testing.T) {
	model := filepath.Join(t.TempDir(), "voice.onnx")
	synth, err := Detect(Config{Binary: fakePiper(t), Model: model, CacheDir: t.TempDir()})
	if err == nil || synth == nil || !strings.Contains(err.Error(), "voice model not found") {
		t.Fatalf("expected a missing model error, got %+v / %v", synth, err)
	}
}

func TestDetectPiperRequiresConfig(t *testing.T) {
	dir := t.TempDir()
	model := filepath.Join(dir, "voice.onnx")
	if err := os.WriteFile(model, []byte("stub"), 0o644); err != nil {
		t.Fatal(err)
	}
	synth, err := Detect(Config{Binary: fakePiper(t), Model: model, CacheDir: t.TempDir()})
	if err == nil || synth == nil || !strings.Contains(err.Error(), "voice config not found") {
		t.Fatalf("expected a missing config error, got %+v / %v", synth, err)
	}
}

func TestDetectPiper(t *testing.T) {
	dir := t.TempDir()
	model := filepath.Join(dir, "voice.onnx")
	if err := os.WriteFile(model, []byte("stub"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(model+".json", []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	synth, err := Detect(Config{Binary: fakePiper(t), Model: model, CacheDir: filepath.Join(dir, "cache")})
	if err != nil {
		t.Fatalf("detect: %v", err)
	}
	if synth.Engine() != "piper" || synth.Model() != model || synth.Binary() == "" {
		t.Fatalf("unexpected synthesizer: engine=%q model=%q binary=%q", synth.Engine(), synth.Model(), synth.Binary())
	}
}

func TestValidKey(t *testing.T) {
	if !validKey("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef") {
		t.Fatal("expected valid key")
	}
	if validKey("../../etc/passwd") || validKey("ABC") {
		t.Fatal("expected invalid key")
	}
}
