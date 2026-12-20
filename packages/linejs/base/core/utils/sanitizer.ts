/**
 * Display-time text sanitizer, ported from LINE Android 26.18.2
 * (`MalformedCharConfiguration.continuousMalformedCharThreshold`, server
 * setting `function.client_internal.continuous_mal_char_threshold`).
 *
 * It limits runs of "malformed" characters (combining marks, format/control
 * characters, ...) and runs of whitespace by replacing the character that
 * exceeds the threshold with U+202F NARROW NO-BREAK SPACE, which breaks the
 * grapheme cluster. Nothing is removed, normalized, or trimmed; the string
 * length never changes.
 *
 * This is opt-in: linejs does not apply it to message text by default.
 * Callers that render text can run it before display, like the Android
 * client does.
 *
 * Faithfulness notes (matching the Android implementation, including its
 * gaps):
 * - Scanning is by UTF-16 code unit, not code point. Supplementary-plane
 *   combining/format characters (surrogate pairs) are therefore never
 *   counted and reset the run counter, exactly as on Android.
 * - The malformed set is Gujarati block + Arabic Extended-A block +
 *   Grapheme_Cluster_Break Extend/SpacingMark/Control/ZWJ +
 *   U+0C58/U+0C59/U+1CD3/U+301A. It is approximated with Unicode property
 *   escapes: `Grapheme_Extend` for Extend, `Mc` minus the 29 spacing marks
 *   whose GCB is Other for SpacingMark, and Cc/Cf/Zl/Zp minus LF/CR and the
 *   GCB Prepend characters for Control. Small deviations from the ICU set
 *   remain (e.g. Lo spacing marks such as U+0EB3, unassigned code points in
 *   the Control ranges, and Unicode version differences).
 * - Prepend characters (U+0600-U+0605, U+06DD, U+070F, U+0890, U+0891,
 *   U+0D4E) and Hangul Jamo are not in the set and pass through, as on
 *   Android.
 */

export const DEFAULT_MALFORMED_CHAR_THRESHOLD = 30;
export const WHITESPACE_RUN_THRESHOLD = 100;
export const SANITIZER_REPLACEMENT = "\u202f";

/** Arabic Extended-A marks blanked instead when the threshold is negative. */
const NEGATIVE_THRESHOLD_MARKS = new Set([
	0x08e3, 0x08e4, 0x08e6, 0x08e7, 0x08e8, 0x08e9, 0x08ed, 0x08ee, 0x08ef, 0x08f0, 0x08f1, 0x08f2,
	0x08f6, 0x08f9,
]);

/** Mc spacing marks whose GCB is Other, so Android does not count them. */
const SPACING_MARK_EXCEPTIONS: ReadonlyArray<readonly [number, number]> = [
	[0x102b, 0x102c],
	[0x1038, 0x1038],
	[0x1062, 0x1064],
	[0x1067, 0x106d],
	[0x1083, 0x1083],
	[0x1087, 0x108c],
	[0x108f, 0x108f],
	[0x109a, 0x109c],
	[0x1a61, 0x1a61],
	[0x1a63, 0x1a64],
	[0xaa7b, 0xaa7b],
	[0xaa7d, 0xaa7d],
];

/** GCB Prepend characters: Cf, but not in the Android malformed set. */
const PREPEND_CHARS = new Set([
	0x0600, 0x0601, 0x0602, 0x0603, 0x0604, 0x0605, 0x06dd, 0x070f, 0x0890, 0x0891, 0x0d4e,
]);

const EXTRA_MALFORMED = new Set([0x0c58, 0x0c59, 0x1cd3, 0x301a]);

const GRAPHEME_EXTEND = /\p{Grapheme_Extend}/u;
const SPACING_MARK = /\p{Mc}/u;
const CONTROL_LIKE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const WHITE_SPACE = /\p{White_Space}/u;

/**
 * Whether a single UTF-16 code unit is in the Android malformed set.
 * Surrogate halves never match, which reproduces the Android behavior for
 * supplementary-plane characters.
 */
export function isMalformedCharCodeUnit(codeUnit: number): boolean {
	// Block=Gujarati, Block=Arabic_Extended_A
	if ((codeUnit >= 0x0a80 && codeUnit <= 0x0aff) || (codeUnit >= 0x08a0 && codeUnit <= 0x08ff)) {
		return true;
	}
	if (EXTRA_MALFORMED.has(codeUnit)) return true;
	if (codeUnit === 0x200d) return true; // GCB=ZWJ
	if (PREPEND_CHARS.has(codeUnit)) return false;
	const char = String.fromCharCode(codeUnit);
	if (GRAPHEME_EXTEND.test(char)) return true;
	if (SPACING_MARK.test(char)) {
		return !SPACING_MARK_EXCEPTIONS.some(([lo, hi]) => codeUnit >= lo && codeUnit <= hi);
	}
	if (codeUnit === 0x000a || codeUnit === 0x000d) return false; // LF/CR are not GCB Control
	return CONTROL_LIKE.test(char);
}

function breakLongRun(
	text: string,
	threshold: number,
	isTarget: (codeUnit: number) => boolean,
): string {
	if (text.length < threshold) return text;
	let count = 0;
	let out: string[] | null = null;
	for (let i = 0; i < text.length; i++) {
		const codeUnit = text.charCodeAt(i);
		count = isTarget(codeUnit) ? count + 1 : 0;
		if (count > threshold) {
			out ??= text.split("");
			out[i] = SANITIZER_REPLACEMENT;
			count = 0;
		} else if (codeUnit === 0x202f) {
			// An existing (or previously inserted) U+202F resets the run.
			count = 0;
		}
	}
	return out ? out.join("") : text;
}

export interface SanitizeOptions {
	/**
	 * `continuousMalformedCharThreshold`. Default 30. `0` also means 30
	 * (it does not disable the check). A negative value switches to the
	 * alternative mode that blanks 14 specific Arabic Extended-A marks.
	 */
	threshold?: number;
}

/**
 * Sanitize text for display the way LINE Android 26.18.2 does: limit
 * malformed-character runs (default threshold 30), then limit whitespace
 * runs to 100. See the module comment for exact semantics and gaps.
 */
export function sanitizeDisplayText(text: string, options: SanitizeOptions = {}): string {
	const threshold = options.threshold ?? DEFAULT_MALFORMED_CHAR_THRESHOLD;
	let result: string;
	if (threshold < 0) {
		result = text.replace(/[\u08e3\u08e4\u08e6-\u08e9\u08ed-\u08f2\u08f6\u08f9]/g, (char) =>
			NEGATIVE_THRESHOLD_MARKS.has(char.charCodeAt(0)) ? " " : char,
		);
	} else {
		result = breakLongRun(
			text,
			threshold === 0 ? DEFAULT_MALFORMED_CHAR_THRESHOLD : threshold,
			isMalformedCharCodeUnit,
		);
	}
	return breakLongRun(result, WHITESPACE_RUN_THRESHOLD, (codeUnit) =>
		WHITE_SPACE.test(String.fromCharCode(codeUnit)),
	);
}
