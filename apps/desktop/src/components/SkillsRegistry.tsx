import React, { useState, useEffect, useCallback } from 'react';
import {
  fetchSkillsRegistry,
  mountSkillsDirectory,
  unmountSkillsDirectory,
  toggleSkillActive,
  notifySkillsUpdated,
  type ScannedSkill,
} from '../services/skillsApi';
import { SettingsPageHeader, SettingsPageShell } from './ui/SettingsPageHeader';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Switch } from './ui/Switch';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { Banner } from './ui/Banner';
import { G2Toast } from './ui/G2Toast';
import { useLanguage } from './LanguageContext';
import { AgentCapabilityTabs } from './AgentCapabilityTabs';
import { AgentCliCapabilityPreview } from './AgentCliCapabilityPreview';
import { AdditionalCliAgents } from './AdditionalCliAgents';
import type { AgentCapabilityTabId } from '../services/agentCapabilityTiers';
import { consumeSettingsAgentTab } from '../services/cliConfigApi';
import { pickSkillsDirectory, WorkspacePickerError } from '../services/pickSkillsDirectory';
import {
  fetchCapabilityPacks,
  importCapabilityPack,
  uninstallCapabilityPack,
  type CapabilityPackRecord,
} from '../services/capabilityPackApi';
import { Input } from './ui/Input';

export type { ScannedSkill };

export const SkillsRegistry: React.FC = () => {
  const { t } = useLanguage();
  const [scannedSkills, setScannedSkills] = useState<ScannedSkill[]>([]);
  const [mountedDirectories, setMountedDirectories] = useState<string[]>([]);
  const [newDirPath, setNewDirPath] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [capabilityTab, setCapabilityTab] = useState<AgentCapabilityTabId>('clutch');
  const [capabilityPacks, setCapabilityPacks] = useState<CapabilityPackRecord[]>([]);
  const [packImportPath, setPackImportPath] = useState('');
  const [packBusy, setPackBusy] = useState(false);

  useEffect(() => {
    const stashed = consumeSettingsAgentTab();
    if (stashed) setCapabilityTab(stashed);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [data, packs] = await Promise.all([
        fetchSkillsRegistry(),
        fetchCapabilityPacks(),
      ]);
      setMountedDirectories(data.mounted_directories);
      setScannedSkills(data.skills);
      setCapabilityPacks(packs);
      notifySkillsUpdated();
    } catch {
      setErrorMsg(t('Sidecar unavailable — cannot load skills registry.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleToggleGlobalSkill = async (key: string) => {
    const skill = scannedSkills.find((item) => item.key === key);
    if (!skill) return;
    try {
      const data = await toggleSkillActive(key, !skill.isActiveGlobally);
      setScannedSkills(data.skills);
      notifySkillsUpdated();
    } catch {
      setErrorMsg(t('Failed to update skill — Sidecar may be offline.'));
    }
  };

  const handlePickDirectory = async () => {
    setErrorMsg('');
    try {
      const selected = await pickSkillsDirectory();
      if (selected) {
        setNewDirPath(selected);
      }
    } catch (err) {
      setErrorMsg(err instanceof WorkspacePickerError ? err.message : t('Could not open folder picker.'));
    }
  };

  const handleMountDirectory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDirPath.trim()) return;
    const path = newDirPath.trim();
    if (mountedDirectories.includes(path)) {
      setSuccessMsg(t('Directory is already mounted'));
      setTimeout(() => setSuccessMsg(''), 2000);
      return;
    }

    try {
      const data = await mountSkillsDirectory(path);
      setMountedDirectories(data.mounted_directories);
      setScannedSkills(data.skills);
      setNewDirPath('');
      const count = data.skills.length;
      setSuccessMsg(
        count > 0
          ? t('Mounted and discovered {count} skill(s).').replace('{count}', String(count))
          : t('Directory mounted. No SKILL.md files found yet.'),
      );
      notifySkillsUpdated();
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Mount failed.');
    }
  };

  const handleUnmount = async (dir: string) => {
    try {
      const data = await unmountSkillsDirectory(dir);
      setMountedDirectories(data.mounted_directories);
      setScannedSkills(data.skills);
      notifySkillsUpdated();
    } catch {
      setErrorMsg('Failed to unmount directory.');
    }
  };

  const handleImportPack = async () => {
    const path = packImportPath.trim();
    if (!path || packBusy) return;
    if (!window.confirm(t('Capability pack import confirmation'))) return;
    setPackBusy(true);
    setErrorMsg('');
    try {
      const imported = await importCapabilityPack(path);
      setPackImportPath('');
      setSuccessMsg(
        t('Capability pack imported: {name}').replace('{name}', imported.name),
      );
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('Capability pack import failed.'));
    } finally {
      setPackBusy(false);
    }
  };

  const handleUninstallPack = async (pack: CapabilityPackRecord) => {
    if (packBusy) return;
    if (!window.confirm(t('Capability pack uninstall confirmation'))) return;
    setPackBusy(true);
    setErrorMsg('');
    try {
      await uninstallCapabilityPack(pack.id);
      setSuccessMsg(
        t('Capability pack uninstalled: {name}').replace('{name}', pack.name),
      );
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('Capability pack uninstall failed.'));
    } finally {
      setPackBusy(false);
    }
  };

  return (
    <SettingsPageShell>
      <SettingsPageHeader
        isModalStyle
        icon="school"
        title={t('Global Skills Registry')}
        description={t('Yunbao Skills Registry applies to the built-in agent. CLI tabs show native skill directories (read-only).')}
      />

        <AgentCapabilityTabs activeTab={capabilityTab} onTabChange={setCapabilityTab} />

        {capabilityTab === 'claude-cli' ? (
          <AgentCliCapabilityPreview agentType="claude-cli" kind="skills" />
        ) : null}
        {capabilityTab === 'opencode-cli' ? (
          <AgentCliCapabilityPreview agentType="opencode-cli" kind="skills" />
        ) : null}
        {capabilityTab === 'mimo-cli' ? (
          <AgentCliCapabilityPreview agentType="mimo-cli" kind="skills" />
        ) : null}
        {capabilityTab === 'more' ? <AdditionalCliAgents /> : null}

        {capabilityTab === 'clutch' ? (
        <>
        {errorMsg && (
          <Banner variant="warning">{errorMsg}</Banner>
        )}

        <section className="g2-skills-mount-section">
          <div className="g2-skills-section-header">
            <div className="g2-skills-section-copy">
              <h3 className="g2-skills-section-title">{t('Search Paths')}</h3>
              <p className="g2-skills-section-description">{t('Paths stored in Application Support and scanned on refresh.')}</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void refresh()}
              disabled={loading}
            >
              {t('Rescan')}
            </Button>
          </div>

          {loading ? (
            <p className="g2-skills-empty-state">{t('Loading skills registry…')}</p>
          ) : mountedDirectories.length === 0 ? (
            <p className="g2-skills-empty-state">{t('No skill directories mounted.')}</p>
          ) : (
            <div className="g2-skills-mounted-list">
              {mountedDirectories.map((dir) => (
                <div
                  key={dir}
                  className="g2-skills-mounted-row"
                >
                  <div className="g2-skills-mounted-path">
                    <YunbaoIcon name="folder_open" role="metadata" />
                    <span title={dir}>{dir}</span>
                  </div>
                  <IconButton
                    size="sm"
                    label={t('Unmount directory')}
                    onClick={() => void handleUnmount(dir)}
                    title={t('Unmount directory')}
                    className="g2-skills-remove-button"
                  >
                    <YunbaoIcon name="delete" role="control" />
                  </IconButton>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={(e) => void handleMountDirectory(e)} className="g2-skills-mount-form">
            <div className="g2-skills-mount-controls">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handlePickDirectory()}
              >
                <YunbaoIcon name="folder_open" role="control" />
                {t('Choose folder')}
              </Button>
              <Input
                type="text"
                value={newDirPath}
                onChange={(e) => setNewDirPath(e.target.value)}
                placeholder={t('e.g. ~/.cursor/skills')}
                size="sm"
                className="g2-skills-path-input"
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={!newDirPath.trim()}
              >
                {t('+ Mount Root')}
              </Button>
            </div>
            <p className="g2-skills-section-description">
              {t('Hidden folders (e.g. ~/.cursor/skills): type the path directly, or press Cmd+Shift+. in the picker to show hidden files.')}
            </p>
          </form>

          {successMsg && (
            <G2Toast
              variant="success"
              title={successMsg}
              dismissLabel={t('Dismiss')}
              onDismiss={() => setSuccessMsg('')}
            />
          )}
        </section>

        <section className="g2-skills-pack-section">
          <div className="g2-skills-section-copy">
            <h3 className="g2-skills-section-title">
              {t('Capability packs')}
            </h3>
            <p className="g2-skills-section-description">
              {t('Capability packs combine Skills, Hooks, and MCP servers. Review the source before importing.')}
            </p>
          </div>
          <div className="g2-skills-pack-controls">
            <Input
              type="text"
              data-testid="capability-pack-import-path"
              value={packImportPath}
              onChange={(event) => setPackImportPath(event.target.value)}
              placeholder={t('/path/to/pack-dir or .zip')}
              size="sm"
              className="g2-skills-path-input"
            />
            <Button
              variant="primary"
              size="sm"
              data-testid="capability-pack-import-btn"
              disabled={!packImportPath.trim() || packBusy}
              onClick={() => void handleImportPack()}
            >
              {packBusy ? t('Working…') : t('Import pack')}
            </Button>
          </div>
          {capabilityPacks.length ? (
            <ul className="g2-skills-pack-list">
              {capabilityPacks.map((pack) => {
                const counts = pack.component_counts;
                return (
                  <li
                    key={pack.id}
                    className="g2-skills-pack-row"
                  >
                    <div className="g2-skills-pack-copy">
                      <p className="g2-skills-pack-name">
                        {pack.name || pack.id}
                        {pack.version ? ` · ${pack.version}` : ''}
                      </p>
                      <p className="g2-skills-pack-meta">
                        {counts
                          ? `${counts.skills} Skills · ${counts.hooks} Hooks · ${counts.mcp} MCP`
                          : pack.id}
                      </p>
                    </div>
                    <Button
                      variant="danger-soft"
                      size="sm"
                      data-testid={`capability-pack-uninstall-${pack.id}`}
                      disabled={packBusy}
                      onClick={() => void handleUninstallPack(pack)}
                    >
                      {t('Uninstall')}
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="g2-skills-empty-state">
              {t('No capability packs installed.')}
            </p>
          )}
        </section>

        <section className="g2-skills-discovered-section">
          <div className="g2-skills-section-header">
            <h3 className="g2-skills-section-title">{t('Discovered Skills')}</h3>
            <span className="g2-skills-result-count">{scannedSkills.length} {t('FOUND')}</span>
          </div>

          {scannedSkills.length === 0 ? (
            <p className="g2-skills-empty-state">{t('No skills discovered yet.')}</p>
          ) : (
            <div className="g2-skills-list">
              {scannedSkills.map(skill => (
                <div
                  key={skill.key}
                  className="g2-skills-row"
                >
                  <div className="g2-skills-row-copy">
                    <div className="g2-skills-row-heading">
                      <span className="g2-skills-row-name">{skill.label}</span>
                      <span className="g2-skills-source-pill">{skill.source}</span>
                    </div>
                    <p className="g2-skills-row-description">{skill.desc}</p>
                  </div>

                  <div className="g2-skills-row-state">
                    <Switch
                      checked={skill.isActiveGlobally}
                      onCheckedChange={() => void handleToggleGlobalSkill(skill.key)}
                      label={t('Toggle global skill')}
                      title={t('Toggle global skill')}
                    />
                    {skill.isActiveGlobally ? (
                      <span className="g2-skills-state-pill is-active">{t('ACTIVE')}</span>
                    ) : (
                      <span className="g2-skills-state-pill">{t('Inactive')}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
        </>
        ) : null}
    </SettingsPageShell>
  );
};
