import React from 'react';

import { resolveToolBrandLogo } from '../services/brandLogos';
import type { AiToolStatus } from '../services/toolsApi';
import { ProviderMark } from './ui/ProviderMark';

export function AiToolIcon({
  tool,
  dimmed = false,
}: {
  tool: AiToolStatus;
  dimmed?: boolean;
}) {
  const logo = resolveToolBrandLogo(tool.id);
  return (
    <ProviderMark
      src={logo}
      alt={tool.name}
      size="card"
      framed
      dimmed={dimmed}
      fallbackIcon={tool.icon}
    />
  );
}
