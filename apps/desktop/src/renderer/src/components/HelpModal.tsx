import type { ReactNode } from 'react';
import { shortcutRegistry } from '../../../shared/shortcuts';
import { Modal, formatCombo } from './primitives';

export function HelpModal({ onClose }: { onClose: () => void }): ReactNode {
  const groups = shortcutRegistry.grouped();
  return (
    <Modal title="快捷键速查" onClose={onClose} footer={<div className="left hint-text">输入法组合中的按键不会触发快捷键；Ctrl+Space 已特意避开。</div>}>
      <div className="shortcut-grid">
        {groups.map(g => (
          <div key={g.group} style={{ gridColumn: 'span 1' }}>
            <div className="hint-text" style={{ margin: '4px 0 6px', fontWeight: 500, color: 'var(--text-1)' }}>{g.group}</div>
            {g.items.map(d => (
              <div key={d.id} className="sc-row">
                <span className="sc-desc">{d.description}</span>
                <kbd>{formatCombo(d.combo)}</kbd>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}
