import { getExtension, normalizeType } from './classify';

const INVALID = /[<>:"/\\|?*]/g;
/**
 * Caracteres que se eliminan (no se sustituyen): control (U+0000-001F, U+007F), dirección bidi
 * (U+202A-202E, U+2066-2069, U+061C), control C1 (U+0080-009F), ancho cero (U+200B-200F, U+2060, U+FEFF) y separadores de línea (U+2028/2029).
 * Evitan nombres que se ven distintos de lo que son (p. ej. RTL override).
 */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;
/**
 * Emojis y símbolos pictográficos (p. ej. "✔️", "🔥", "🇪🇸", "👍🏽", "1️⃣"), con sus selectores de variación,
 * modificadores de tono, banderas y marca de teclado. Se eliminan de los nombres de archivo.
 * Se conservan ©, ® y ™ (son texto legítimo) y los dígitos, # y *.
 */
const EMOJI = /(?![©®™])\p{Extended_Pictographic}|[\p{Emoji_Modifier}\p{Regional_Indicator}︎️⃣]/gu;
/** Nombres reservados de Windows (con o sin extensión). */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export const MAX_NAME_LENGTH = 120;

export function sanitizeFilename(name: string): string {
  const cleaned = name.replace(INVISIBLE, '').replace(EMOJI, '').replace(INVALID, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
  let out = cleaned.slice(0, MAX_NAME_LENGTH).replace(/[. ]+$/, '');
  // "CON", "nul.algo"...: Windows los rechaza aunque lleven extensión.
  if (RESERVED.test(out.split('.')[0]?.trimEnd() ?? '')) out = `_${out}`;
  return out;
}

/**
 * Quita de un nombre tecleado por el usuario las extensiones indicadas al final (".mp4", ".mp4.mp4"),
 * para no duplicarlas cuando el motor añade la suya. Cualquier otra cosa tras un punto (".exe")
 * se conserva como parte del nombre: la extensión final nunca la controla el usuario.
 */
export function stripTypedExtension(name: string, exts: readonly string[]): string {
  let out = name.trim();
  for (;;) {
    const lower = out.toLowerCase();
    const hit = exts.find((e) => lower.endsWith(`.${e.toLowerCase()}`));
    if (!hit) return out;
    out = out.slice(0, out.length - hit.length - 1).trimEnd();
  }
}

/**
 * Nombre base seguro elegido por el usuario. Si queda vacío se usa `fallback` (ya saneado).
 * `stripExts`: extensiones que, tecleadas al final, se descartan (la real la pone el motor).
 */
export function sanitizeBaseName(input: string, fallback: string, stripExts: readonly string[] = []): string {
  const clean = sanitizeFilename(stripTypedExtension(input, stripExts));
  return clean !== '' ? clean : sanitizeFilename(fallback) || 'video';
}

/** Nombre final: base saneada + extensión fija. Es la única vía por la que se construye el archivo. */
export function composeFilename(base: string, ext: string, fallback = 'video'): string {
  return `${sanitizeBaseName(base, fallback, [ext])}.${ext}`;
}

/** Nombre base por defecto de una descarga HLS: título de la página + calidad elegida. */
export function defaultHlsBase(pageTitle: string, quality: string): string {
  const title = sanitizeFilename(pageTitle) || 'video';
  return quality ? `${title} [${quality}]` : title;
}

/** Únicas extensiones con las que se guarda un medio directo. */
export const MEDIA_EXTENSIONS: readonly string[] = ['mp4', 'm4v', 'webm', 'mkv', 'mov', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'ogv', 'opus', 'wav', 'flac'];

const CONTENT_TYPE_EXT: Readonly<Record<string, string>> = {
  'video/mp4': 'mp4',
  'video/x-m4v': 'm4v',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/quicktime': 'mov',
  'video/ogg': 'ogv',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
};

/**
 * Extensión de guardado de un medio directo. Siempre un elemento de MEDIA_EXTENSIONS: primero la de la URL
 * si está en la lista blanca, luego la del Content-Type, y si no `mp4`. Lo que diga la URL (.hta, .php...)
 * nunca llega al nombre del archivo.
 */
export function directExtension(url: string, contentType?: string | null): string {
  const fromUrl = getExtension(url);
  if (MEDIA_EXTENSIONS.includes(fromUrl)) return fromUrl;
  const fromType = CONTENT_TYPE_EXT[normalizeType(contentType)];
  return fromType ?? 'mp4';
}

/**
 * Nombre base por defecto de un medio directo: el de la URL, o el título de la página.
 * Con `preferTitle` (título fiable del player) el título tiene prioridad sobre el nombre de la URL.
 */
export function defaultDirectBase(url: string, pageTitle = '', preferTitle = false): string {
  if (preferTitle) {
    const t = sanitizeFilename(pageTitle);
    if (t !== '') return t;
  }
  let base = '';
  try {
    const last = new URL(url).pathname.split('/').pop() ?? '';
    base = decodeURIComponent(last);
  } catch {
    base = '';
  }
  const ext = getExtension(url);
  const stem = ext !== '' && ext.length <= 5 ? base.slice(0, base.length - ext.length - 1) : base;
  return sanitizeFilename(stem) || sanitizeFilename(pageTitle) || 'video';
}

/** Nombre de archivo seguro a partir de la URL, usando el título de la página como respaldo. */
export function suggestFilename(url: string, pageTitle = '', contentType?: string | null): string {
  return `${defaultDirectBase(url, pageTitle)}.${directExtension(url, contentType)}`;
}
