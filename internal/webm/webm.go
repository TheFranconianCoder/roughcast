// Package webm writes and repairs Matroska/WebM header metadata without external tools.
package webm

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
)

// ErrUnsupported means the file is not a WebM layout this package can patch safely.
var ErrUnsupported = errors.New("unsupported webm layout")

const (
	idEBML      = 0x1A45DFA3
	idSegment   = 0x18538067
	idSeekHead  = 0x114D9B74
	idInfo      = 0x1549A966
	idDuration  = 0x4489
	idDateUTC   = 0x4461
	idTimeScale = 0x2AD7B1

	// 2-byte id, 1-byte size, 8-byte float64.
	durationElementSize = 11
	headerReadLimit     = 8 << 20
	defaultTimeScale    = 1_000_000 // nanoseconds per segment tick (one millisecond)
)

type element struct {
	id        uint64
	size      uint64
	unknown   bool
	start     int
	idLen     int
	sizeLen   int
	dataStart int
	dataEnd   int
}

func readID(data []byte) (uint64, int, error) {
	if len(data) == 0 {
		return 0, 0, io.ErrUnexpectedEOF
	}
	first := data[0]
	length := 1
	mask := byte(0x80)
	for length <= 4 && first&mask == 0 {
		mask >>= 1
		length++
	}
	if length > 4 || length > len(data) {
		return 0, 0, ErrUnsupported
	}
	var value uint64
	for index := 0; index < length; index++ {
		value = value<<8 | uint64(data[index])
	}
	return value, length, nil
}

func readSize(data []byte) (uint64, int, bool, error) {
	if len(data) == 0 {
		return 0, 0, false, io.ErrUnexpectedEOF
	}
	first := data[0]
	length := 1
	mask := byte(0x80)
	for length <= 8 && first&mask == 0 {
		mask >>= 1
		length++
	}
	if length > 8 || length > len(data) {
		return 0, 0, false, ErrUnsupported
	}
	value := uint64(first) & uint64(mask-1)
	for index := 1; index < length; index++ {
		value = value<<8 | uint64(data[index])
	}
	unknown := value == (uint64(1)<<(7*length))-1
	return value, length, unknown, nil
}

func encodeSize(value uint64, length int) ([]byte, error) {
	if length < 1 || length > 8 {
		return nil, fmt.Errorf("%w: invalid vint length %d", ErrUnsupported, length)
	}
	limit := (uint64(1) << (7 * length)) - 1
	if value >= limit {
		return nil, fmt.Errorf("%w: size %d does not fit in %d bytes", ErrUnsupported, value, length)
	}
	out := make([]byte, length)
	for index := length - 1; index >= 0; index-- {
		out[index] = byte(value)
		value >>= 8
	}
	out[0] |= 0x80 >> (length - 1)
	return out, nil
}

func minSizeLength(value uint64) int {
	for length := 1; length <= 8; length++ {
		if value < (uint64(1)<<(7*length))-1 {
			return length
		}
	}
	return 0
}

func parseElement(data []byte, pos int) (element, error) {
	if pos < 0 || pos >= len(data) {
		return element{}, io.ErrUnexpectedEOF
	}
	id, idLen, err := readID(data[pos:])
	if err != nil {
		return element{}, err
	}
	sizePos := pos + idLen
	if sizePos >= len(data) {
		return element{}, io.ErrUnexpectedEOF
	}
	size, sizeLen, unknown, err := readSize(data[sizePos:])
	if err != nil {
		return element{}, err
	}
	dataStart := sizePos + sizeLen
	if dataStart > len(data) {
		return element{}, io.ErrUnexpectedEOF
	}
	end := len(data)
	if !unknown {
		if size <= uint64(len(data)-dataStart) {
			end = dataStart + int(size)
		}
	}
	return element{
		id:        id,
		size:      size,
		unknown:   unknown,
		start:     pos,
		idLen:     idLen,
		sizeLen:   sizeLen,
		dataStart: dataStart,
		dataEnd:   end,
	}, nil
}

func findSegment(data []byte) (element, error) {
	pos := 0
	for pos < len(data) {
		el, err := parseElement(data, pos)
		if err != nil {
			return element{}, err
		}
		if el.id == idSegment {
			return el, nil
		}
		if el.unknown || el.dataEnd <= pos {
			break
		}
		pos = el.dataEnd
	}
	return element{}, fmt.Errorf("%w: no segment", ErrUnsupported)
}

func findInfo(data []byte, segment element) (element, bool, error) {
	end := len(data)
	if !segment.unknown && segment.dataEnd < end {
		end = segment.dataEnd
	}
	pos := segment.dataStart
	seekHead := false
	for pos < end {
		el, err := parseElement(data, pos)
		if err != nil {
			return element{}, seekHead, err
		}
		if el.id == idSeekHead {
			seekHead = true
		}
		if el.id == idInfo {
			return el, seekHead, nil
		}
		if el.unknown || el.dataEnd <= pos {
			break
		}
		pos = el.dataEnd
	}
	return element{}, seekHead, fmt.Errorf("%w: no info element", ErrUnsupported)
}

func readHeader(path string) ([]byte, int64, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, 0, err
	}
	defer file.Close() //nolint:errcheck
	info, err := file.Stat()
	if err != nil {
		return nil, 0, err
	}
	if info.Size() <= 0 {
		return nil, 0, fmt.Errorf("%w: empty file", ErrUnsupported)
	}
	length := int64(headerReadLimit)
	if info.Size() < length {
		length = info.Size()
	}
	data := make([]byte, length)
	if _, err := io.ReadFull(file, data); err != nil {
		return nil, 0, err
	}
	return data, info.Size(), nil
}

func durationBytes(ticks float64) []byte {
	raw := make([]byte, durationElementSize)
	raw[0] = 0x44
	raw[1] = 0x89
	raw[2] = 0x88
	binary.BigEndian.PutUint64(raw[3:], math.Float64bits(ticks))
	return raw
}

func writeDurationAt(path string, offset int, raw []byte) error {
	file, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	defer file.Close() //nolint:errcheck
	_, err = file.WriteAt(raw, int64(offset))
	return err
}

// PatchDurationFile sets the WebM Info duration in place when possible, or rewrites the header
// when the duration element is missing. It returns the resulting file size.
func PatchDurationFile(path string, durationMS int64) (int64, error) {
	if durationMS <= 0 {
		return 0, fmt.Errorf("%w: duration must be positive", ErrUnsupported)
	}
	seconds := float64(durationMS) / 1000

	data, fileSize, err := readHeader(path)
	if err != nil {
		return fileSize, err
	}
	ebml, err := parseElement(data, 0)
	if err != nil || ebml.id != idEBML {
		return fileSize, fmt.Errorf("%w: no ebml header", ErrUnsupported)
	}
	segment, err := findSegment(data)
	if err != nil {
		return fileSize, err
	}
	info, seekHead, err := findInfo(data, segment)
	if err != nil {
		return fileSize, err
	}

	var duration, dateUTC element
	hasDuration := false
	hasDateUTC := false
	timeScale := uint64(defaultTimeScale)
	pos := info.dataStart
	for pos < info.dataEnd {
		el, err := parseElement(data, pos)
		if err != nil {
			return fileSize, err
		}
		switch el.id {
		case idDuration:
			duration = el
			hasDuration = true
		case idDateUTC:
			dateUTC = el
			hasDateUTC = true
		case idTimeScale:
			var value uint64
			for index := 0; index < int(el.size) && index < 8; index++ {
				value = value<<8 | uint64(data[el.dataStart+index])
			}
			if value > 0 {
				timeScale = value
			}
		}
		if el.unknown || el.dataEnd <= pos {
			break
		}
		pos = el.dataEnd
	}

	// Matroska stores the duration in segment ticks, not seconds.
	ticks := seconds * 1e9 / float64(timeScale)

	if hasDuration {
		switch duration.size {
		case 8:
			raw := make([]byte, 8)
			binary.BigEndian.PutUint64(raw, math.Float64bits(ticks))
			if err := writeDurationAt(path, duration.dataStart, raw); err != nil {
				return fileSize, err
			}
			return fileSize, nil
		case 4:
			raw := make([]byte, 4)
			binary.BigEndian.PutUint32(raw, math.Float32bits(float32(ticks)))
			if err := writeDurationAt(path, duration.dataStart, raw); err != nil {
				return fileSize, err
			}
			return fileSize, nil
		default:
			return fileSize, fmt.Errorf("%w: unexpected duration size %d", ErrUnsupported, duration.size)
		}
	}

	// The append-only muxer writes DateUTC here; its 11 bytes can carry a duration without
	// shifting any subsequent cluster offsets.
	if hasDateUTC && dateUTC.size == 8 && dateUTC.idLen+dateUTC.sizeLen+8 == durationElementSize {
		if err := writeDurationAt(path, dateUTC.start, durationBytes(ticks)); err != nil {
			return fileSize, err
		}
		return fileSize, nil
	}

	if seekHead {
		return fileSize, fmt.Errorf("%w: seek head would need offset repair", ErrUnsupported)
	}

	newInfoSize := info.size + durationElementSize
	sizeLen := info.sizeLen
	encodedSize, err := encodeSize(newInfoSize, sizeLen)
	if err != nil {
		sizeLen = minSizeLength(newInfoSize)
		if sizeLen == 0 {
			return fileSize, fmt.Errorf("%w: info element is too large", ErrUnsupported)
		}
		encodedSize, err = encodeSize(newInfoSize, sizeLen)
		if err != nil {
			return fileSize, err
		}
	}
	delta := durationElementSize + (sizeLen - info.sizeLen)

	header := make([]byte, len(data))
	copy(header, data)
	copy(header[info.start+info.idLen:], encodedSize)

	if !segment.unknown {
		newSegmentSize := segment.size + uint64(delta)
		encodedSegment, err := encodeSize(newSegmentSize, segment.sizeLen)
		if err != nil {
			return fileSize, fmt.Errorf("%w: segment size needs a wider header", ErrUnsupported)
		}
		copy(header[segment.start+segment.idLen:], encodedSegment)
	}

	temp, err := os.CreateTemp(filepath.Dir(path), ".webm-*.tmp")
	if err != nil {
		return fileSize, err
	}
	tempName := temp.Name()
	defer func() {
		_ = temp.Close()
		_ = os.Remove(tempName)
	}()
	if err := temp.Chmod(0o600); err != nil {
		return fileSize, err
	}
	prefixEnd := info.start + info.idLen + sizeLen
	if _, err := temp.Write(header[:prefixEnd]); err != nil {
		return fileSize, err
	}
	if _, err := temp.Write(data[info.dataStart:info.dataEnd]); err != nil {
		return fileSize, err
	}
	if _, err := temp.Write(durationBytes(ticks)); err != nil {
		return fileSize, err
	}
	source, err := os.Open(path)
	if err != nil {
		return fileSize, err
	}
	defer source.Close() //nolint:errcheck
	if _, err := source.Seek(int64(info.dataEnd), io.SeekStart); err != nil {
		return fileSize, err
	}
	if _, err := io.Copy(temp, source); err != nil {
		return fileSize, err
	}
	if err := temp.Sync(); err != nil {
		return fileSize, err
	}
	if err := temp.Close(); err != nil {
		return fileSize, err
	}
	if err := os.Rename(tempName, path); err != nil {
		return fileSize, err
	}
	return fileSize + int64(delta), nil
}
