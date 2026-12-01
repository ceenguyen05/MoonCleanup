// Hotbar glyphs of the v1.0 tools (slots 5 and 6). The HUD Holster merges these into its icon table, so tool 5 (Static
// Rake) and tool 6 (Ion Curtain) get their own glyph instead of the fallback brush.

import { Waves, Zap } from "lucide-react";
import type { IconComponent } from "../icons/Icon";

export const TOOL_ICON_V2: Readonly<Record<string, IconComponent>> = {
  "tool.static_rake": Zap,
  "tool.ion_curtain": Waves,
};
