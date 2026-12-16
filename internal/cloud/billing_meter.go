package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
)

const meterMaxSize = 2 << 20
const meterMaxAge = 300

var errMeter = errors.New("计量数据暂不可用")

// FreshMeterReading reports whether a trusted sample is eligible at the given second.
func FreshMeterReading(observedAt, now int64) bool {
	return observedAt <= now && observedAt >= now-meterMaxAge
}

// ImportMeterFile reads the configured local handoff only. Absence is normal
// between deployments. Neither filesystem nor decoder errors leave this layer.
func (a *App) ImportMeterFile(ctx context.Context, path string) error {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return errMeter
	}
	f, err := openMeterFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return errMeter
	}
	defer f.Close()
	return a.importMeter(ctx, f)
}

type meterSample struct {
	profile         string
	start, at, used int64
	disabled        bool
}

// Parse a complete bounded document before applying any sample. Exact field
// names and unambiguous keys are important because one field is irreversible.
func readMeter(in io.Reader) (map[string]*meterSample, error) {
	raw, err := io.ReadAll(io.LimitReader(in, meterMaxSize+1))
	if err != nil || len(raw) > meterMaxSize {
		return nil, errMeter
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	eat := func(expected any) bool {
		token, e := d.Token()
		return e == nil && token == expected
	}
	if !eat(json.Delim('{')) || !eat("samples") || !eat(json.Delim('[')) {
		return nil, errMeter
	}
	rows := make(map[string]*meterSample)
	for d.More() {
		if !eat(json.Delim('{')) {
			return nil, errMeter
		}
		fields := make(map[string]any, 5)
		for d.More() {
			key, err := d.Token()
			name, ok := key.(string)
			if _, seen := fields[name]; err != nil || !ok || seen || len(fields) == 5 {
				return nil, errMeter
			}
			value, e := d.Token()
			if _, nested := value.(json.Delim); e != nil || nested {
				return nil, errMeter
			}
			fields[name] = value
		}
		if !eat(json.Delim('}')) {
			return nil, errMeter
		}
		id, _ := fields["profileId"].(string)
		if !ValidProfileID(id) {
			continue
		}
		_, duplicate := rows[id]
		// A duplicate profile has no winner, irrespective of record order.
		rows[id] = nil
		if duplicate || len(fields) != 5 {
			continue
		}
		startNum, _ := fields["startAt"].(json.Number)
		observedNum, _ := fields["observedAt"].(json.Number)
		usedNum, _ := fields["usedBytes"].(json.Number)
		start, e1 := startNum.Int64()
		at, e2 := observedNum.Int64()
		used, e3 := usedNum.Int64()
		disabled, ok := fields["disabled"].(bool)
		if e1 == nil && e2 == nil && e3 == nil && ok && start > 0 && at >= start && used >= 0 {
			rows[id] = &meterSample{id, start, at, used, disabled}
		}
	}
	if !eat(json.Delim(']')) || !eat(json.Delim('}')) {
		return nil, errMeter
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, errMeter
	}
	return rows, nil
}

func (a *App) importMeter(ctx context.Context, in io.Reader) error {
	rows, err := readMeter(in)
	if err != nil {
		return errMeter
	}
	var failure error
	for _, row := range rows {
		if err := ctx.Err(); err != nil {
			return err
		}
		if row == nil || !FreshMeterReading(row.at, a.now().Unix()) {
			continue
		}
		// Replayed and ineligible rows are normal in a periodic snapshot.
		if err := a.recordUsage(ctx, *row, true); err != nil && !errors.Is(err, errBillingUsage) {
			failure = errMeter
		}
	}
	return failure
}
