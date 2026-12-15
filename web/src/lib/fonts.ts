export type FontGroupName = 'Handwriting' | 'Sans' | 'Serif' | 'Mono' | 'Display';

export interface FontChoice {
  id: string;
  label: string;
  stack: string;
  group: FontGroupName;
}

export const FONTS: FontChoice[] = [
  { id: 'Dancing Script', label: 'Dancing Script', group: 'Handwriting', stack: '"Dancing Script", cursive' },
  { id: 'Caveat', label: 'Caveat', group: 'Handwriting', stack: '"Caveat", cursive' },
  { id: 'Kalam', label: 'Kalam', group: 'Handwriting', stack: '"Kalam", cursive' },
  { id: 'Patrick Hand', label: 'Patrick Hand', group: 'Handwriting', stack: '"Patrick Hand", cursive' },
  {
    id: 'Shadows Into Light',
    label: 'Shadows Into Light',
    group: 'Handwriting',
    stack: '"Shadows Into Light", cursive',
  },
  { id: 'Inter', label: 'Inter', group: 'Sans', stack: '"Inter", system-ui, sans-serif' },
  { id: 'Space Grotesk', label: 'Space Grotesk', group: 'Sans', stack: '"Space Grotesk", system-ui, sans-serif' },
  { id: 'Lora', label: 'Lora', group: 'Serif', stack: '"Lora", Georgia, serif' },
  { id: 'Playfair Display', label: 'Playfair Display', group: 'Serif', stack: '"Playfair Display", Georgia, serif' },
  { id: 'JetBrains Mono', label: 'JetBrains Mono', group: 'Mono', stack: '"JetBrains Mono", ui-monospace, monospace' },
  { id: 'Bebas Neue', label: 'Bebas Neue', group: 'Display', stack: '"Bebas Neue", Impact, sans-serif' },
];

export const FONT_GROUPS: Array<{ name: FontGroupName; fonts: FontChoice[] }> = (
  ['Handwriting', 'Sans', 'Serif', 'Mono', 'Display'] as FontGroupName[]
).map((name) => ({ name, fonts: FONTS.filter((font) => font.group === name) }));

export function fontFamily(id: string): string {
  return FONTS.find((font) => font.id === id)?.stack ?? FONTS[0].stack;
}

export async function loadFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  await Promise.all(
    FONTS.map(async (font) => {
      try {
        await document.fonts.load(`400 64px "${font.id}"`);
        await document.fonts.load(`600 64px "${font.id}"`);
      } catch {
        // A missing weight falls back to the family's loaded face or the stack.
      }
    }),
  );
  await document.fonts.ready;
}
