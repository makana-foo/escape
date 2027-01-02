/** Calls the evaluator makes while it evaluates. Those that do not depend on each other overlap and can
 * be answered in any order, but for those of `rotate`, which makes one after the other. A rejection
 * becomes an error diagnostic at the expression that needed the call, with the error's message: never put
 * a secret in one. Reject with a `HostFailure` instead to end the operation. */
export interface Host extends SecretHost {
  /** The definition of an imported environment. `name` is the name it is evaluated under, which can
   * differ from the imported one, for example after resolving a version. */
  loadEnvironment(name: string): Promise<{ name: string; yaml: string }>;
  /** Rejects unless `importer` may import `imported`. Called for every import, also of an environment
   * that is loaded already. */
  authorizeImport(importer: string, imported: string, importerIsRoot: boolean): Promise<void>;
  /** The provider of an `fn::open::<name>`, asked for once in each operation. Rejects if there is none. */
  loadProvider(name: string): Promise<Provider>;
  /** The rotator of an `fn::rotate::<name>`, asked for once in each operation. Rejects if there is none. */
  loadRotator(name: string): Promise<Rotator>;
}

/** The secrets of the environment with the given name: the request's, or one `loadEnvironment` named.
 * An operation asks for all that it can at once. Both return a `Uint8Array`. WebCrypto returns an `ArrayBuffer`, which is refused: wrap it. */
export interface SecretHost {
  encrypt(environment: string, plaintext: Uint8Array): Promise<Uint8Array>;
  decrypt(environment: string, ciphertext: Uint8Array): Promise<Uint8Array>;
}

export interface Provider {
  /** ESC schemas, as in Pulumi's `EscSchemaSchema`. */
  inputs: object | boolean;
  outputs: object | boolean;
  /** `inputs` is the JSON text of a map of ESC values, `{"region": {"value": "eu", …}}`. Returns the
   * JSON text of one ESC value, in which every level is an object with `value` or `"unknown": true`;
   * mark secrets with `"secret": true`. */
  open(inputs: string, context: ExecutionContext): Promise<string>;
}

/** Where a call is evaluated, as in Pulumi's `EnvExecContext`. */
export interface ExecutionContext {
  /** The environment being evaluated. */
  rootEnvironment: string;
  /** The one whose definition holds the call. */
  currentEnvironment: string;
  /** All of the `context` property: the request's, with `rootEnvironment` and `currentEnvironment`. */
  values: Record<string, unknown>;
}

/** `path` is where the rotator is in the definition of `currentEnvironment`, as in `Rotation.rotators`. */
export interface Rotator {
  /** Input, persisted state and output ESC schemas. The input schema may name `rotateOnly` inputs. */
  inputs: object | boolean;
  state: object | boolean;
  outputs: object | boolean;
  /** Opens the current state and returns the output as a JSON ESC value. `inputs` is a JSON map of
   * ESC values; `state` is one JSON ESC value, with a null value when there is no state. */
  open(inputs: string, state: string, context: ExecutionContext, path: string): Promise<string>;
  /** Returns a new state as JSON text of an object ESC value without unknowns. If it is secret as a
   * whole, each member is stored as a secret, with its name in plaintext. `state` is null on the first
   * rotation. A number that is not secret is stored as a string, as Pulumi ESC does.
   *
   * Store the new state for `path` durably before returning it. The evaluation can still fail after
   * this, and then `Rotation.yaml` never arrives, while the old credential may be gone. */
  rotate(
    inputs: string,
    state: string | null,
    context: ExecutionContext,
    path: string,
  ): Promise<string>;
}

export interface EvaluationRequest {
  name: string;
  yaml: string;
  /** The `context` property, such as `{pulumi: {user: {login}}}`. The evaluator adds
   * `currentEnvironment` and `rootEnvironment`. The operation rejects if it nests too deeply to be
   * read, which is at more than 100 levels. */
  context: Record<string, unknown>;
  /** Keeps what each value was merged from. `pulumi env get` shows it; an open session does not need it. */
  trace: boolean;
}

/** The ESC API's `EnvironmentDiagnostic`. */
export interface Diagnostic {
  severity: "error" | "warning";
  summary: string;
  path?: string;
  range?: { environment: string; begin: Position; end: Position };
  /** Where it really is, which is often more precise than `range`. Only from a `check` with `positions`.
   * Errors in invalid YAML have it as well, but not those that are about no place in a definition. It can
   * be empty, for example where a `}` is missing. */
  exact?: ExactLocation;
}
export interface Position {
  line: number;
  column: number;
  /** 0 on the last line of a definition, as in Pulumi ESC. */
  byte: number;
}

export interface Evaluation {
  /** The JSON text of Pulumi's `esc.Environment`. Text, because it can hold numbers that JavaScript would
   * round. A result can come with errors: look for those in `diagnostics`, not for null.
   *
   * Null when the definition is not valid YAML, or not that of an environment, and when the result exceeds
   * a limit. `open` and `rotate` also return null for errors that they find before evaluating, such as an
   * unknown function or a malformed path. */
  environment: string | null;
  diagnostics: Diagnostic[];
}
/** As in the Language Server Protocol: both count from zero, and characters are UTF-16 code units, as in
 * a JavaScript string. */
export interface ExactPosition {
  line: number;
  character: number;
}
export interface ExactRange {
  start: ExactPosition;
  end: ExactPosition;
}
export interface ExactLocation {
  /** The name of the environment whose definition it is in. */
  environment: string;
  range: ExactRange;
}
/** An expression in the checked definition. */
export interface ExpressionPosition {
  /** As in `Diagnostic.path`, so for example `values.a[0]`, or `values.a["fn::join"]` for an argument. */
  path: string;
  /** Its key, unless it is in a list. */
  key?: ExactRange;
  /** Empty for a value that was left out, as in `a:`. */
  range: ExactRange;
  /** The references in a string, each as a list of its segments. */
  references?: ReferenceSegment[][];
}
export interface ReferenceSegment {
  /** Empty for a name that was left out, as after `${ok.`. */
  key?: string;
  index?: number;
  /** With its dot or brackets, as in `.name` and `["name"]`. */
  range: ExactRange;
  /** The value that it leads to. Absent if there is none, or if it is from `context` or a provider. */
  target?: ExactLocation;
}
export interface Check extends Evaluation {
  /** With `positions` in the request: the JSON text of an `ExpressionPosition[]`, with every expression in
   * document order, also outside `values`. Text, as hosts mostly pass it on. Null for invalid YAML, and
   * with an error diagnostic if it exceeds `maxOutput`. */
  positions?: string | null;
}

/** A function that can be called without naming a provider or rotator in the key. */
export interface BuiltinFunction {
  /** Such as `fn::join`. */
  name: string;
  /** The ESC schema of its argument, as `check` exports it with a call. `true` takes anything. */
  argSchema: object | boolean;
  /** One sentence. */
  description: string;
}

export interface Rotation extends Evaluation {
  /** Requested root rotators in document order, with paths relative to `values`. `error` says why there
   * is no new state. A rotator whose new state cannot be opened has none, but there is a diagnostic. */
  rotators: { path: string; name: string; error?: string }[];
  /** The definition with successful states written back, or null if none could be written.
   * State secrets are plaintext `fn::secret`; the caller encrypts and stores the definition. */
  yaml: string | null;
}

export interface Rewrite {
  /** Null when there are diagnostics. Only the first YAML document is kept. */
  yaml: string | null;
  diagnostics: Diagnostic[];
}

/** Every operation rejects with a `TypeError` for a request of the wrong types, and with an
 * `EvaluatorCrash` when it runs out of memory or stack. */
export interface Evaluator {
  /** Evaluates without opening providers. Secrets are decrypted only with `showSecrets`. Evaluates what it
   * can of a definition with errors, as Pulumi ESC does. An expression with one is mostly unknown, but
   * not always: an unknown function, for example, is an object with that key. So is an `fn::secret` beside
   * another key, and plaintext in it is not marked as a secret.
   *
   * `unknownContext` has property paths in `context` to what is not known yet, such as
   * `["pulumi.openDuration"]`. What uses it is unknown. The result still has the value that `context` gives
   * it, and its schema, so pass `""` for a string, as Pulumi Cloud does. A path that nothing is at is an
   * error diagnostic.
   *
   * With `positions`, the result also says where everything in the definition is, for an editor. The
   * ranges in `environment` and `Diagnostic.range` stay as Pulumi ESC has them: they mix several units,
   * and do not reach into text that is quoted or folded. */
  check(
    request: EvaluationRequest & { showSecrets: boolean; unknownContext?: string[]; positions?: boolean },
    host: Host,
  ): Promise<Check>;
  /** Evaluates, decrypts secrets and opens providers. The result is plaintext. Calls nothing if the
   * definition has errors that are found before evaluating. */
  open(request: EvaluationRequest, host: Host): Promise<Evaluation>;
  /** Rotates the root definition, selecting all rotators when `paths` is absent or empty. A path that
   * no rotator is at is an error diagnostic. One that cannot be read is too, and nothing is rotated.
   *
   * Nothing is rotated either if an import, at any depth, is refused, cannot be loaded or does not parse.
   * `${environments.…}` counts as an import. Providers and rotators are still opened, with their current state.
   * With `rotateOnFailedImport`, rotators whose inputs are known rotate anyway, as in Pulumi ESC. An input
   * can then have the value of an earlier import that the failed one would have overridden. */
  rotate(
    request: EvaluationRequest & { paths?: string[]; rotateOnFailedImport?: boolean },
    host: Host,
  ): Promise<Rotation>;
  /** Replaces every plaintext `fn::secret` in the definition with ciphertext, or returns diagnostics if
   * one is not a string and would stay in plaintext. Rejects when the host cannot encrypt, with its
   * error as the `cause`. */
  encryptSecrets(name: string, yaml: string, host: SecretHost): Promise<Rewrite>;
  /** Replaces the ciphertext below `values` with plaintext. Rejects when the host cannot decrypt, with
   * its error as the `cause`. */
  decryptSecrets(name: string, yaml: string, host: SecretHost): Promise<Rewrite>;
  /** The built-in functions, by name. Does not include those of single providers and rotators, such as
   * `fn::open::aws-login`. */
  functions(): Promise<BuiltinFunction[]>;
}

/** The definition needed more memory or stack than an evaluation has. */
export class EvaluatorCrash extends Error {}

/** For a host to throw from any of its functions, or those of its providers and rotators, when it failed
 * itself and the definition is not to blame, such as when its storage is offline. The operation then
 * rejects at once with an error that has this one as its `cause`, and there are no diagnostics. Nothing
 * more is called, but calls that were begun are not cancelled.
 *
 * In `rotate`, rotators before this may have new states, which the error does not have: store each state
 * in the rotator's own `rotate`. To let the others finish when one fails, throw another error there. */
export class HostFailure extends Error {}

/** What one evaluation may take, in bytes. Exceeding either is an error diagnostic. Both are estimates
 * of what fits: near them, a definition can run out of its instance's 128 MiB first, which is an
 * `EvaluatorCrash`. With a `budget` of 32 MiB that is much less likely. */
export interface Limits {
  /** Roughly the memory for evaluating, not counting the JSON of the result. 64 MiB by default. */
  budget?: number;
  /** The JSON of the environment. 32 MiB by default. */
  maxOutput?: number;
}

/** Operations that run at the same time each have an instance of their own, with at most 128 MiB of
 * memory whatever the limits are. Bound how many run at once. The evaluator keeps instances that
 * are done for the next operations, up to 32 MiB each and 256 MiB in all. Their memory can still hold
 * what the last ones decrypted. Throws if the host has no `WebAssembly.Suspending`. */
export function createEvaluator(module: WebAssembly.Module, limits?: Limits): Evaluator;
