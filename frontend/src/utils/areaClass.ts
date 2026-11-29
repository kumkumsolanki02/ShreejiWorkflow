/** Letter used as the wage-area class, e.g. "A - Inside city" → "A". */
export function areaClassLetter(area?: string | null) {
	const raw = String(area || '').trim();
	if (!raw) return '';
	const beforeDash = raw.split(/\s*-\s*/)[0].trim();
	const match = /^([A-Za-z])/.exec(beforeDash);
	return match ? match[1].toUpperCase() : '';
}

/** Turns a hardcoded `"C" Class City` (or A/B/…) into the `{area}` placeholder. */
export function normalizeAreaPlaceholder(text: string) {
	return String(text || '').replace(/"([A-Za-z])"(\s*Class\s*City)/gi, '"{area}"$2');
}

/**
 * Fills `{area}` and any existing quoted "X" Class City with the organization's area class letter.
 * Keeps older saved settings that still say "C" in sync with the org area.
 */
export function applyAreaClass(text: string, area?: string | null) {
	const value = String(text || '');
	const letter = areaClassLetter(area);
	if (!letter) return value.replace(/\{area\}/gi, '');
	return value
		.replace(/\{area\}/gi, letter)
		.replace(/"([A-Za-z])"(\s*Class\s*City)/gi, `"${letter}"$2`);
}

/** Sample area used only in Settings live previews. */
export const PREVIEW_AREA = 'A - Inside city';
