// This file is overlaid into the pinned SDK's eval test package by esc_harness.blood.
// Sharing that package lets the reference use exactly the upstream fixture providers and loaders.
package eval

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"

	"github.com/pulumi/pulumi/sdk/v3/go/common/esc"
	"github.com/pulumi/pulumi/sdk/v3/go/common/esc/syntax"
	"github.com/pulumi/pulumi/sdk/v3/go/common/resource"
)

type referenceResult struct {
	Values      map[string]any   `json:"values"`
	Secrets     []string         `json:"secrets"`
	Unknowns    []string         `json:"unknowns"`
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
	// Some cycles of merged values never end in Pulumi ESC. Go would let them take a gigabyte first.
	debug.SetMaxStack(64 << 20)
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

type referencePatchInput struct {
	Path   string   `json:"path"`
	Value  any      `json:"value"`
	Secret []string `json:"secret"`
}

func patchValue(path string, v any, secret []string) esc.Value {
	out := esc.Value{Secret: slices.Contains(secret, path)}
	switch v := v.(type) {
	case []any:
		items := make([]esc.Value, len(v))
		for i, child := range v {
			items[i] = patchValue(path+"["+strconv.Itoa(i)+"]", child, secret)
		}
		out.Value = items
	case map[string]any:
		members := make(map[string]esc.Value, len(v))
		for k, child := range v {
			members[k] = patchValue(referenceKey(path, k), child, secret)
		}
		out.Value = members
	default:
		out.Value = v
	}
	return out
}

// memoryEnvironments serves imports from memory, as Blood's harness binary does, so that the
// benchmark does not charge either engine for reading files.
type memoryEnvironments struct{ definitions map[string][]byte }

func (e *memoryEnvironments) LoadEnvironment(_ context.Context, name string) ([]byte, string, Decrypter, error) {
	definition, ok := e.definitions[name]
	if !ok {
		return nil, "", nil, fmt.Errorf("environment %q not found", name)
	}
	return definition, name, rot128{}, nil
}

func (e *memoryEnvironments) AuthorizeImport(_ context.Context, _, _ string, _ bool) error {
	return nil
}

// runBench parses, evaluates with full traces and serializes the environment, repeatedly, and
// prints the last result.
func runBench(name, root string, repeats int) error {
	source, err := io.ReadAll(os.Stdin)
	if err != nil {
		return err
	}
	environments := &memoryEnvironments{definitions: map[string][]byte{}}
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".yaml") {
			return err
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		definition, err := os.ReadFile(path)
		environments.definitions[strings.TrimSuffix(filepath.ToSlash(relative), ".yaml")] = definition
		return err
	})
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
	var last []byte
	for range repeats {
		decl, _, err := LoadYAMLBytes(name, source)
		if err != nil {
			return err
		}
		env, diags := EvalEnvironment(context.Background(), name, decl, rot128{}, testProviders{}, environments,
			execContext, EvalOptions{TraceMode: TraceModeFull})
		last, err = json.Marshal(referenceGolden{Eval: env, EvalDiags: diags})
		if err != nil {
			return err
		}
	}
	// The most memory this process has had, as the Blood side reports it.
	status, _ := os.ReadFile("/proc/self/status")
	for line := range strings.Lines(string(status)) {
		if strings.HasPrefix(line, "VmHWM:") {
			fmt.Fprint(os.Stderr, line)
		}
	}
	_, err = os.Stdout.Write(last)
	return err
}

// runRewrite encrypts or decrypts the secrets of a definition.
func runRewrite(name, direction string) error {
	source, err := io.ReadAll(os.Stdin)
	if err != nil {
		return err
	}
	rewrite := func() ([]byte, error) { return EncryptSecrets(context.Background(), name, source, rot128{}) }
	if direction == "decrypt" {
		rewrite = func() ([]byte, error) { return DecryptSecrets(context.Background(), name, source, rot128{}) }
	}
	out, err := rewrite()
	if err != nil {
		return err
	}
	_, err = os.Stdout.Write(out)
	return err
}

// runCanonical rewrites a document as go-yaml marshals it, so that documents which differ only in
// layout and quoting compare equal.
func runCanonical(indent string) error {
	source, err := io.ReadAll(os.Stdin)
	if err != nil {
		return err
	}
	width, err := strconv.Atoi(indent)
	if err != nil {
		return err
	}
	var doc yaml.Node
	if err := yaml.Unmarshal(source, &doc); err != nil {
		return err
	}
	var normalize func(n *yaml.Node)
	normalize = func(n *yaml.Node) {
		if n.Kind == yaml.ScalarNode {
			n.Style &^= yaml.DoubleQuotedStyle | yaml.SingleQuotedStyle
			if n.Tag == "!!null" {
				n.Value = "null"
			}
		}
		for _, child := range n.Content {
			normalize(child)
		}
	}
	normalize(&doc)
	encoder := yaml.NewEncoder(os.Stdout)
	encoder.SetIndent(width)
	// An empty document and an empty mapping define the same environment.
	if len(doc.Content) == 0 || len(doc.Content[0].Content) == 0 {
		return nil
	}
	return encoder.Encode(doc.Content[0])
}

// runApply writes the patches in ESC_PATCHES, or those of a rotation, into the definition.
func runApply(name, root string) error {
	source, err := io.ReadAll(os.Stdin)
	if err != nil {
		return err
	}
	var patches []*Patch
	if raw := os.Getenv("ESC_PATCHES"); raw != "" {
		var inputs []referencePatchInput
		decoder := json.NewDecoder(strings.NewReader(raw))
		decoder.UseNumber()
		if err := decoder.Decode(&inputs); err != nil {
			return err
		}
		for _, p := range inputs {
			patches = append(patches, &Patch{DocPath: p.Path, Replacement: patchValue("", p.Value, p.Secret)})
		}
	} else {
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
		decl, _, err := LoadYAMLBytes(name, source)
		if err != nil {
			return err
		}
		_, rotation, _ := RotateEnvironment(context.Background(), name, decl, rot128{}, testProviders{},
			&testEnvironments{root: root}, execContext, rotatePaths, EvalOptions{})
		patches = rotation.Patches()
	}
	out, err := ApplyValuePatches(source, patches)
	if err != nil {
		return err
	}
	_, err = os.Stdout.Write(out)
	return err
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
	// Traces are not part of this projection.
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
	if os.Getenv("ESC_APPLY") == "1" {
		run = func() error { return runApply(os.Args[2], os.Args[3]) }
	}
	if direction := os.Getenv("ESC_REWRITE"); direction != "" {
		run = func() error { return runRewrite(os.Args[2], direction) }
	}
	if os.Getenv("ESC_BENCH") == "1" {
		run = func() error { return runBench(os.Args[2], os.Args[3], repeats) }
	}
	if indent := os.Getenv("ESC_CANONICAL"); indent != "" {
		run = func() error { return runCanonical(indent) }
	}
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
