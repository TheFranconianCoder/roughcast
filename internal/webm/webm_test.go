package webm

import (
	"bytes"
	"encoding/binary"
	"errors"
	"math"
	"os"
	"path/filepath"
	"testing"
)

var (
	ebmlID     = []byte{0x1A, 0x45, 0xDF, 0xA3}
	segmentID  = []byte{0x18, 0x53, 0x80, 0x67}
	seekHeadID = []byte{0x11, 0x4D, 0x9B, 0x74}
	infoID     = []byte{0x15, 0x49, 0xA9, 0x66}
	trackID    = []byte{0x16, 0x54, 0xAE, 0x6B}
	clusterID  = []byte{0x1F, 0x43, 0xB6, 0x75}
)

func ebmlElement(id, payload []byte) []byte {
	size, err := encodeSize(uint64(len(payload)), 8)
	if err != nil {
		panic(err)
	}
	out := append([]byte{}, id...)
	out = append(out, size...)
	out = append(out, payload...)
	return out
}

func timestampScale() []byte {
	return ebmlElement([]byte{0x2A, 0xD7, 0xB1}, []byte{0x0F, 0x42, 0x40})
}

// dateUTC uses a one-byte size field so the element is exactly 11 bytes and can be swapped.
func dateUTC() []byte {
	out := []byte{0x44, 0x61, 0x88}
	out = binary.BigEndian.AppendUint64(out, uint64(0))
	return out
}

func durationElement(seconds float64) []byte {
	out := []byte{0x44, 0x89, 0x88}
	out = binary.BigEndian.AppendUint64(out, math.Float64bits(seconds))
	return out
}

func buildWebM(infoPayload []byte, segmentKnown bool, withSeekHead, withCluster bool) []byte {
	segmentPayload := []byte{}
	if withSeekHead {
		segmentPayload = append(segmentPayload, ebmlElement(seekHeadID, []byte{0x00})...)
	}
	segmentPayload = append(segmentPayload, ebmlElement(infoID, infoPayload)...)
	segmentPayload = append(segmentPayload, ebmlElement(trackID, []byte{0x00})...)
	if withCluster {
		segmentPayload = append(segmentPayload, ebmlElement(clusterID, []byte("cluster-data"))...)
	}
	out := append([]byte{}, ebmlElement(ebmlID, nil)...)
	out = append(out, segmentID...)
	if segmentKnown {
		size, _ := encodeSize(uint64(len(segmentPayload)), 8)
		out = append(out, size...)
	} else {
		out = append(out, 0xFF)
	}
	out = append(out, segmentPayload...)
	return out
}

func writeTemp(t *testing.T, data []byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "raw.webm")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatalf("write temp: %v", err)
	}
	return path
}

func findDurationTicks(t *testing.T, data []byte) (float64, bool) {
	t.Helper()
	ebml, err := parseElement(data, 0)
	if err != nil || ebml.id != idEBML {
		t.Fatalf("parse ebml: %v", err)
	}
	segment, err := findSegment(data)
	if err != nil {
		t.Fatalf("find segment: %v", err)
	}
	info, _, err := findInfo(data, segment)
	if err != nil {
		t.Fatalf("find info: %v", err)
	}
	for pos := info.dataStart; pos < info.dataEnd; {
		el, err := parseElement(data, pos)
		if err != nil {
			t.Fatalf("parse info child: %v", err)
		}
		if el.id == idDuration {
			switch el.size {
			case 8:
				raw := binary.BigEndian.Uint64(data[el.dataStart : el.dataStart+8])
				return math.Float64frombits(raw), true
			case 4:
				raw := binary.BigEndian.Uint32(data[el.dataStart : el.dataStart+4])
				return float64(math.Float32frombits(raw)), true
			}
		}
		pos = el.dataEnd
	}
	return 0, false
}

func TestPatchReplacesDateUTCInPlace(t *testing.T) {
	info := append(timestampScale(), dateUTC()...)
	original := buildWebM(info, false, false, true)
	path := writeTemp(t, original)

	size, err := PatchDurationFile(path, 2500)
	if err != nil {
		t.Fatalf("patch: %v", err)
	}
	if size != int64(len(original)) {
		t.Fatalf("size = %d, want %d", size, len(original))
	}
	patched, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	ticks, ok := findDurationTicks(t, patched)
	if !ok || math.Abs(ticks-2500) > 0.01 {
		t.Fatalf("duration ticks = %v, found = %v", ticks, ok)
	}
	if !bytes.Equal(patched[len(patched)-len("cluster-data"):], []byte("cluster-data")) {
		t.Fatalf("cluster data changed")
	}
}

func TestPatchUpdatesExistingDurationInPlace(t *testing.T) {
	info := append(timestampScale(), durationElement(0)...)
	original := buildWebM(info, false, false, false)
	path := writeTemp(t, original)

	size, err := PatchDurationFile(path, 4000)
	if err != nil {
		t.Fatalf("patch: %v", err)
	}
	if size != int64(len(original)) {
		t.Fatalf("size = %d, want %d", size, len(original))
	}
	patched, _ := os.ReadFile(path)
	ticks, ok := findDurationTicks(t, patched)
	if !ok || math.Abs(ticks-4000) > 0.01 {
		t.Fatalf("duration ticks = %v, found = %v", ticks, ok)
	}
}

func TestPatchInsertsDurationWithoutSeekHead(t *testing.T) {
	info := timestampScale()
	original := buildWebM(info, false, false, true)
	path := writeTemp(t, original)

	size, err := PatchDurationFile(path, 1500)
	if err != nil {
		t.Fatalf("patch: %v", err)
	}
	if size != int64(len(original)+durationElementSize) {
		t.Fatalf("size = %d, want %d", size, len(original)+durationElementSize)
	}
	patched, _ := os.ReadFile(path)
	ticks, ok := findDurationTicks(t, patched)
	if !ok || math.Abs(ticks-1500) > 0.01 {
		t.Fatalf("duration ticks = %v, found = %v", ticks, ok)
	}
	if !bytes.Equal(patched[len(patched)-len("cluster-data"):], []byte("cluster-data")) {
		t.Fatalf("cluster data changed")
	}
}

func TestPatchUpdatesKnownSegmentSize(t *testing.T) {
	info := timestampScale()
	original := buildWebM(info, true, false, false)
	path := writeTemp(t, original)

	size, err := PatchDurationFile(path, 1250)
	if err != nil {
		t.Fatalf("patch: %v", err)
	}
	if size != int64(len(original)+durationElementSize) {
		t.Fatalf("size = %d, want %d", size, len(original)+durationElementSize)
	}
	patched, _ := os.ReadFile(path)
	segment, err := findSegment(patched)
	if err != nil {
		t.Fatalf("find segment: %v", err)
	}
	if segment.size != uint64(len(patched)-segment.dataStart) {
		t.Fatalf("segment size = %d, payload = %d", segment.size, len(patched)-segment.dataStart)
	}
	if _, ok := findDurationTicks(t, patched); !ok {
		t.Fatalf("duration missing")
	}
}

func TestPatchRejectsSeekHeadInsertion(t *testing.T) {
	original := buildWebM(timestampScale(), false, true, false)
	path := writeTemp(t, original)

	_, err := PatchDurationFile(path, 1500)
	if !errors.Is(err, ErrUnsupported) {
		t.Fatalf("err = %v, want ErrUnsupported", err)
	}
	unchanged, _ := os.ReadFile(path)
	if !bytes.Equal(unchanged, original) {
		t.Fatalf("file changed despite unsupported layout")
	}
}

func TestPatchRejectsNonWebM(t *testing.T) {
	path := writeTemp(t, []byte("not a webm file"))
	if _, err := PatchDurationFile(path, 1000); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("err = %v, want ErrUnsupported", err)
	}
}
