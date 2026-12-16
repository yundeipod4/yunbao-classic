import { describe, expect, it } from 'vitest';
import {
  filterSlashCommands,
  matchExactSlashCommand,
} from './slashCommands';

describe('slashCommands', () => {
  it('exposes the upstream runtime commands before skills', () => {
    expect(filterSlashCommands('').map((command) => command.id)).toEqual([
      'plan',
      'compact',
      'todos',
      'help',
    ]);
    expect(filterSlashCommands('co').map((command) => command.id)).toEqual([
      'compact',
    ]);
  });

  it('matches only standalone built-in commands', () => {
    expect(matchExactSlashCommand(' /plan ')?.id).toBe('plan');
    expect(matchExactSlashCommand('/skill:review')).toBeNull();
    expect(matchExactSlashCommand('/plan then write')).toBeNull();
  });
});
