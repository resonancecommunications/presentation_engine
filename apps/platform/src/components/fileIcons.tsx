import { FileText, Film, Globe, Image as ImageIcon, Music, Presentation } from "lucide-react";
import type { FileCategory } from "@resonance/shared";

/** Icon for a file category (presentation, document, video…). */
export function FileIcon({ category }: { category: FileCategory | string }) {
  switch (category) {
    case "presentation":
      return <Presentation />;
    case "video":
      return <Film />;
    case "audio":
      return <Music />;
    case "image":
      return <ImageIcon />;
    case "web_content":
      return <Globe />;
    default:
      return <FileText />;
  }
}
