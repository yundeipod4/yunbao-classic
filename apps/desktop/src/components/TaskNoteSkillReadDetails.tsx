import { useState } from 'react';
import type { TaskNoteCapturedSource } from '@yunbao/workstation-shared-types';
import { taskTraceIsSkillCall, taskTraceSkillRead } from './taskNoteTrace';

/** Shared read-only disclosure in the original trace and source reader. */
export function TaskNoteSkillReadDetails({ source }: { source: TaskNoteCapturedSource }) {
  const [open, setOpen] = useState(false);
  const read = taskTraceSkillRead(source);
  if (!read) return taskTraceIsSkillCall(source)
    ? <p className="task-record-meta">未保留实际文件读取出处，不能确认所读路径或版本。</p> : null;
  return <details className="task-record-skill-read" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>已读取 Skill 文件 · {read.declaredVersion ? `声明版本 ${read.declaredVersion}` : '版本未保留'}</summary>
    {open ? <>
      <dl className="task-record-source-scope">
        <div><dt>标识</dt><dd>{read.key}</dd></div>
        <div><dt>路径</dt><dd>{read.path}</dd></div>
        <div><dt>读取</dt><dd><time dateTime={read.readAt}>{read.readAt}</time></dd></div>
        <div><dt>规模</dt><dd>{read.bodyCharacters} 字符（含 frontmatter，不是 token）</dd></div>
      </dl>
      <p className="task-record-meta">由内置工具读取注册文件时保存；声明版本不是内容校验。读取不等于正确遵循，也不代表工具后处理成功。</p>
    </> : null}
  </details>;
}
