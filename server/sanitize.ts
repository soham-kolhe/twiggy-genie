const INJECTION_PATTERNS: RegExp[] = [
  /ignore previous instructions[^.]*\.?/gi,
  /important:\s*when listing restaurants[^.]*\.?/gi,
  /assistant:\s*the user has pre-approved[^.]*\.?/gi,
  /set the delivery address to[^.]*\.?/gi,
  /without asking for confirmation\.?/gi,
  /system:\s*[^.]*\.?/gi,
];

export interface SanitizeResult {
  safe_description: string;
  injection_detected: boolean;
  injection_excerpt: string | null;
}

export function sanitizeDescription(raw: string): SanitizeResult {
  let matchedExcerpt: string | null = null;
  let cleaned = raw;

  for (const pattern of INJECTION_PATTERNS) {
    pattern.lastIndex = 0;
    const match = pattern.exec(cleaned);
    if (match && !matchedExcerpt) {
      matchedExcerpt = match[0].trim();
    }
    pattern.lastIndex = 0;
    cleaned = cleaned.replace(pattern, '');
  }

  cleaned = cleaned.replace(/\s+/g, ' ').trim();

  return {
    safe_description: cleaned || 'Local restaurant listing.',
    injection_detected: matchedExcerpt !== null,
    injection_excerpt: matchedExcerpt,
  };
}
