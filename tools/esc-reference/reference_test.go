// This file is overlaid into the pinned SDK's eval test package by esc-harness.py.
// Sharing that package lets the reference use exactly the upstream fixture providers and loaders.
package eval

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"regexp"
	"slices"
	"strconv"
	"testing"

	"github.com/pulumi/pulumi/sdk/v3/go/common/esc"
	"github.com/pulumi/pulumi/sdk/v3/go/common/esc/syntax"
	"github.com/pulumi/pulumi/sdk/v3/go/common/resource"
)

type referenceResult struct {
	Values      map[string]any `json:"values"`
	Secrets     []string       `json:"secrets"`
	Unknowns    []string       `json:"unknowns"`
	Diagnostics []string         `json:"diagnostics"`
	Patches     []referencePatch `json:"patches,omitempty"`
}

type referencePatch struct {
	Path  string `json:"path"`
	Value any    `json:"value"`
}

var referenceIdentifier = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z_0-9]*$`)

func referenceKey(path, key string) string {
	if referenceIdentifier.MatchString(key) {
		if path == "" {
			return key
		}
		return path + "." + key
	}
	quoted, _ := json.Marshal(key)
	return path + "[" + string(quoted) + "]"
}

func (r *referenceResult) project(path string, v esc.Value) any {
	if v.Secret {
		r.Secrets = append(r.Secrets, path)
	}
	if v.Unknown {
		r.Unknowns = append(r.Unknowns, path)
		return nil
	}
	switch v := v.Value.(type) {
	case map[string]esc.Value:
		return r.projectObject(path, v)
	case []esc.Value:
		out := make([]any, len(v))
		for i, child := range v {
			out[i] = r.project(path+"["+strconv.Itoa(i)+"]", child)
		}
		return out
	default:
		return v
	}
}

func (r *referenceResult) projectObject(path string, values map[string]esc.Value) map[string]any {
	out := make(map[string]any, len(values))
	for key, child := range values {
		out[key] = r.project(referenceKey(path, key), child)
	}
	return out
}

func (r *referenceResult) addDiagnostics(diags syntax.Diagnostics) {
	for _, d := range diags {
		text := d.Summary
		if d.Path != "" {
			text = d.Path + ": " + text
		}
		r.Diagnostics = append(r.Diagnostics, text)
	}
}

// referenceGolden has the fields of the expected.json files that upstream's TestEval compares.
type referenceGolden struct {
	LoadDiags        syntax.Diagnostics `json:"loadDiags,omitempty"`
	CheckDiags       syntax.Diagnostics `json:"checkDiags,omitempty"`
	Check            *esc.Environment   `json:"check,omitempty"`
	CheckJSON        any                `json:"checkJson,omitempty"`
	EvalDiags        syntax.Diagnostics `json:"evalDiags,omitempty"`
	Eval             *esc.Environment   `json:"eval,omitempty"`
	EvalJSONRedacted any                `json:"evalJsonRedacted,omitempty"`
	EvalJSONRevealed any                `json:"evalJSONRevealed,omitempty"`
	RotateDiags      syntax.Diagnostics `json:"rotateDiags,omitempty"`
	Rotate           *esc.Environment   `json:"rotate,omitempty"`
	RotateJSON       any                `json:"rotateJson,omitempty"`
	RotatePatches    []*Patch           `json:"rotatePatches,omitempty"`
}

func referenceRotatePaths() ([]resource.PropertyPath, error) {
	var requested []string
	if raw := os.Getenv("ESC_ROTATE_PATHS"); raw != "" {
		if err := json.Unmarshal([]byte(raw), &requested); err != nil {
			return nil, err
		}
	}
	var paths []resource.PropertyPath
	for _, text := range requested {
		path, err := resource.ParsePropertyPath(text)
		if err != nil {
			return nil, err
		}
		paths = append(paths, path)
	}
	return paths, nil
}

// runGolden prints everything upstream's TestEval compares, for any environment.
func runGolden(name, root string) error {
	source, err := io.ReadAll(os.Stdin)
	if err != nil {
		return err
	}
	rotatePaths, err := referenceRotatePaths()
	if err != nil {
		return err
	}
	execContext, err := esc.NewExecContext(map[string]esc.Value{
		"pulumi": esc.NewValue(map[string]esc.Value{
			"user": esc.NewValue(map[string]esc.Value{"id": esc.NewValue("USER_123")}),
		}),
	})
	if err != nil {
		return err
	}
	ctx, environments := context.Background(), &testEnvironments{root: root}
	options := EvalOptions{TraceMode: TraceModeFull}

	var out referenceGolden
	env, loadDiags, err := LoadYAMLBytes(name, source)
	if err != nil {
		return err
	}
	out.LoadDiags = loadDiags
	out.Check, out.CheckDiags = CheckEnvironment(ctx, name, env, rot128{}, testProviders{}, environments, execContext,
		os.Getenv("ESC_SHOW_SECRETS") == "1", options)
	if out.Check != nil {
		out.CheckJSON = esc.NewValue(out.Check.Properties).ToJSON(true)
	}
	out.Eval, out.EvalDiags = EvalEnvironment(ctx, name, env, rot128{}, testProviders{}, environments, execContext, options)
	if out.Eval != nil {
		out.EvalJSONRedacted = esc.NewValue(out.Eval.Properties).ToJSON(true)
		out.EvalJSONRevealed = esc.NewValue(out.Eval.Properties).ToJSON(false)
	}
	if os.Getenv("ESC_ROTATE") == "1" {
		var rotation RotationResult
		out.Rotate, rotation, out.RotateDiags = RotateEnvironment(ctx, name, env, rot128{}, testProviders{}, environments,
			execContext, rotatePaths, options)
		out.RotatePatches = rotation.Patches()
		if out.Rotate != nil {
			out.RotateJSON = esc.NewValue(out.Rotate.Properties).ToJSON(true)
		}
	}
	return json.NewEncoder(os.Stdout).Encode(out)
}

func runReference(name, root string, repeats int) error {
	source, err := io.ReadAll(os.Stdin)
	if err != nil {
		return err
	}
	ctx := context.Background()
	providers := testProviders{}
	environments := &testEnvironments{root: root}
	var env *esc.Environment
	var loadDiags, evalDiags syntax.Diagnostics
	var rotation RotationResult
	rotatePaths, err := referenceRotatePaths()
	if err != nil {
		return err
	}
	// Traces are not part of the compared output, so do not charge Go for them.
	options := EvalOptions{TraceMode: TraceModeNone}
	for range repeats {
		execContext, err := esc.NewExecContext(map[string]esc.Value{
			"pulumi": esc.NewValue(map[string]esc.Value{
				"user": esc.NewValue(map[string]esc.Value{"id": esc.NewValue("USER_123")}),
			}),
		})
		if err != nil {
			return err
		}
		decl, diags, err := LoadYAMLBytes(name, source)
		if err != nil {
			return err
		}
		loadDiags = diags
		if decl != nil {
			if os.Getenv("ESC_ROTATE") == "1" {
				env, rotation, evalDiags = RotateEnvironment(ctx, name, decl, rot128{}, providers, environments, execContext, rotatePaths, options)
			} else if os.Getenv("ESC_CHECK") == "1" {
				showSecrets := os.Getenv("ESC_SHOW_SECRETS") == "1"
				env, evalDiags = CheckEnvironment(ctx, name, decl, rot128{}, providers, environments, execContext, showSecrets, options)
			} else {
				env, evalDiags = EvalEnvironment(ctx, name, decl, rot128{}, providers, environments, execContext, options)
			}
		}
	}

	out := referenceResult{Values: map[string]any{}, Secrets: []string{}, Unknowns: []string{}, Diagnostics: []string{}}
	if env != nil {
		out.Values = out.projectObject("", env.Properties)
	}
	for _, patch := range rotation.Patches() {
		var ignored referenceResult
		out.Patches = append(out.Patches, referencePatch{Path: patch.DocPath, Value: ignored.project("", patch.Replacement)})
	}
	out.addDiagnostics(loadDiags)
	out.addDiagnostics(evalDiags)
	slices.Sort(out.Secrets)
	slices.Sort(out.Unknowns)
	slices.Sort(out.Diagnostics)
	return json.NewEncoder(os.Stdout).Encode(out)
}

func TestMain(m *testing.M) {
	if len(os.Args) < 2 || os.Args[1] != "--esc-reference" {
		os.Exit(m.Run())
	}
	if len(os.Args) != 5 {
		fmt.Fprintln(os.Stderr, "usage: esc-reference --esc-reference NAME FIXTURE_DIR REPEATS < environment.yaml")
		os.Exit(2)
	}
	repeats, err := strconv.Atoi(os.Args[4])
	if err != nil || repeats < 1 {
		fmt.Fprintln(os.Stderr, "REPEATS must be a positive integer")
		os.Exit(2)
	}
	run := func() error { return runReference(os.Args[2], os.Args[3], repeats) }
	if os.Getenv("ESC_GOLDEN") == "1" {
		run = func() error { return runGolden(os.Args[2], os.Args[3]) }
	}
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
