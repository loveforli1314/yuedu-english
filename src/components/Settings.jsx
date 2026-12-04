import { useState } from 'react';
import { api } from '../lib/api.js';

export default function Settings({ settings, onClose, onSave }) {
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl || 'https://api.deepseek.com');
  const [model, setModel] = useState(settings.model || 'deepseek-chat');
  const [dailyMinutes, setDailyMinutes] = useState(settings.dailyMinutes || 30);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const body = { baseUrl, model, dailyMinutes };
      if (apiKey.trim()) body.apiKey = apiKey.trim();
      await onSave(body);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testAI();
      setTestResult({ ok: true, text: `连接正常，模型回复：${res.reply || '（空）'}` });
    } catch (e) {
      setTestResult({ ok: false, text: e.message });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>设置</h3>
        <div className="sub">
          使用 DeepSeek 官方接口。Key 只保存在本机 data/settings.json，不会上传到任何第三方。
        </div>

        <div className="form-row">
          <label>API Key {settings.hasKey && <span className="tag green">已保存</span>}</label>
          <input
            type="password"
            placeholder={settings.hasKey ? '已配置，留空则不修改' : 'sk-...'}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
          />
        </div>

        <div className="form-row">
          <label>接口地址</label>
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        </div>

        <div className="form-row">
          <label>模型</label>
          <input value={model} onChange={(e) => setModel(e.target.value)} />
          <div className="hint" style={{ marginTop: 4 }}>
            常用：deepseek-chat（快、便宜）、deepseek-reasoner（更会拆长难句，略慢）
          </div>
        </div>

        <div className="form-row">
          <label>默认每日学习时长（分钟）</label>
          <select value={dailyMinutes} onChange={(e) => setDailyMinutes(Number(e.target.value))}>
            {[15, 20, 30, 45, 60, 90, 120].map((m) => (
              <option key={m} value={m}>
                {m} 分钟
              </option>
            ))}
          </select>
        </div>

        {testResult && (
          <div
            className="hint"
            style={{
              color: testResult.ok ? 'var(--accent)' : 'var(--rose)',
              background: testResult.ok ? 'var(--accent-soft)' : '#fbeeec',
              padding: '8px 10px',
              borderRadius: 8,
            }}
          >
            {testResult.text}
          </div>
        )}

        <div className="modal-actions">
          <button className="btn" onClick={test} disabled={testing}>
            {testing ? <span className="spin dark" /> : null} 测试连接
          </button>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={save} disabled={saving}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
