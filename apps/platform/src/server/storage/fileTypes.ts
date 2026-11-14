import { extensionOf, FILE_TYPES, parseLinkFile, type FileCategory } from "@resonance/shared";
import { AppError } from "@/server/errors";

/**
 * Upload type validation: the extension must be on the allow-list AND the
 * content's leading bytes must match that kind of file. This rejects renamed
 * executables and corrupted uploads before they reach a presentation computer.
 */

const startsWith = (head: Buffer, sig: number[] | string, offset = 0) => {
  const bytes = typeof sig === "string" ? Buffer.from(sig, "latin1") : Buffer.from(sig);
  return head.length >= offset + bytes.length && head.subarray(offset, offset + bytes.length).equals(bytes);
};

const isZip = (h: Buffer) => startsWith(h, [0x50, 0x4b, 0x03, 0x04]);
const isOle = (h: Buffer) => startsWith(h, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const isIsoMedia = (h: Buffer) => ["ftyp", "moov", "mdat", "wide", "free", "skip"].some((b) => startsWith(h, b, 4));
const isEbml = (h: Buffer) => startsWith(h, [0x1a, 0x45, 0xdf, 0xa3]);
const isRiff = (h: Buffer, kind: string) => startsWith(h, "RIFF") && startsWith(h, kind, 8);
const isMp3 = (h: Buffer) => startsWith(h, "ID3") || (h.length > 1 && h[0] === 0xff && (h[1]! & 0xe0) === 0xe0);
const isAdts = (h: Buffer) => h.length > 1 && h[0] === 0xff && (h[1]! & 0xf6) === 0xf0;
const isText = (h: Buffer) => !h.includes(0);
const textHead = (h: Buffer) => h.toString("utf8").replace(/^﻿/, "").trimStart().toLowerCase();

const CHECKS: Record<string, (h: Buffer) => boolean> = {
  pptx: isZip,
  ppsx: isZip,
  odp: isZip,
  key: isZip,
  ppt: isOle,
  mp4: isIsoMedia,
  m4v: isIsoMedia,
  mov: isIsoMedia,
  m4a: isIsoMedia,
  webm: isEbml,
  mkv: isEbml,
  jpg: (h) => startsWith(h, [0xff, 0xd8, 0xff]),
  jpeg: (h) => startsWith(h, [0xff, 0xd8, 0xff]),
  png: (h) => startsWith(h, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  gif: (h) => startsWith(h, "GIF87a") || startsWith(h, "GIF89a"),
  webp: (h) => isRiff(h, "WEBP"),
  svg: (h) => isText(h) && /<svg[\s>]/.test(textHead(h)),
  mp3: isMp3,
  wav: (h) => isRiff(h, "WAVE"),
  aac: isAdts,
  ogg: (h) => startsWith(h, "OggS"),
  flac: (h) => startsWith(h, "fLaC"),
  pdf: (h) => startsWith(h, "%PDF-"),
  html: (h) => isText(h) && /^(<!doctype html|<html|<head|<body|<!--|<meta|<title|<div|<script|<style)/.test(textHead(h)),
  htm: (h) => isText(h) && /^(<!doctype html|<html|<head|<body|<!--|<meta|<title|<div|<script|<style)/.test(textHead(h)),
  zip: isZip,
  url: (h) => isText(h) && parseLinkFile(h.toString("utf8")) !== null,
};

export function detectFileType(filename: string, head: Buffer): { category: FileCategory; mime: string; ext: string } {
  const ext = extensionOf(filename);
  const type = FILE_TYPES[ext];
  if (!type) {
    throw new AppError(415, "unsupported_file_type", `Unsupported file type${ext ? ` ".${ext}"` : ""}. Allowed: ${Object.keys(FILE_TYPES).join(", ")}`);
  }
  if (head.length === 0) throw new AppError(400, "empty_file", "The file is empty");
  const check = CHECKS[ext];
  if (check && !check(head)) {
    throw new AppError(415, "content_mismatch", `The file content does not look like a valid .${ext} file`);
  }
  return { ...type, ext };
}
