'use client';

import React, { useState, useEffect, useRef } from 'react';
import { AdminDataService } from '../../lib/adminData';
import { AppConfig } from '@365/core';
import { Clock, Globe, Save, Check, BellRing, Sliders, Shield, AlertCircle } from 'lucide-react';

export default function ConfigPage() {
  const [config, setConfig] = useState<AppConfig>(AdminDataService.getConfig());
  const [releaseTime, setReleaseTime] = useState(config.releaseTime || '19:00');
  const [timezone, setTimezone] = useState(config.timezone || 'Asia/Kolkata');
  const [allowExplicit, setAllowExplicit] = useState(Boolean(config.allowExplicit));
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    AdminDataService.fetchConfig().then((c) => {
      setConfig(c);
      if (c.releaseTime) setReleaseTime(c.releaseTime);
      if (c.timezone) setTimezone(c.timezone);
      setAllowExplicit(Boolean(c.allowExplicit));
    });

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const showNotice = (type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setNotice(null), 4000);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const updated = await AdminDataService.updateConfig({
        releaseTime,
        timezone: timezone.trim(),
        allowExplicit,
      });
      setConfig(updated);
      showNotice('success', 'Ritual configuration saved successfully to Supabase.');
    } catch (err: any) {
      showNotice('error', err?.message || 'Failed to save configuration.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-10 max-w-3xl">
      {/* Header */}
      <div className="border-b border-border/80 pb-6">
        <div className="flex items-center space-x-2 text-xs font-mono uppercase tracking-[0.2em] text-primary mb-1.5">
          <Sliders className="w-3.5 h-3.5 text-amber" />
          <span>System Parameters</span>
        </div>
        <h1 className="text-4xl lg:text-5xl font-serif font-bold text-cream tracking-tight">
          Ritual Configuration
        </h1>
        <p className="text-muted text-sm mt-1.5 max-w-xl leading-relaxed">
          Configure the synchronized global release hour, timezone, and explicit content policy for the 365 community drop.
        </p>
      </div>

      {notice && (
        <div
          className={`border px-4 py-3 rounded-2xl text-xs flex items-center ${
            notice.type === 'error'
              ? 'bg-rose-950/40 border-rose-500/40 text-rose-200'
              : 'bg-surface-container border-primary/40 text-cream'
          }`}
        >
          {notice.type === 'error' ? (
            <AlertCircle className="w-4 h-4 mr-2 text-rose-400" />
          ) : (
            <Check className="w-4 h-4 mr-2 text-primary" />
          )}
          {notice.text}
        </div>
      )}

      {/* Configuration Form */}
      <form onSubmit={handleSave} className="bg-surface border border-border p-6 sm:p-8 rounded-3xl space-y-8">
        <div>
          <label
            htmlFor="release-time-input"
            className="block text-xs font-mono uppercase tracking-wider text-muted font-semibold mb-2 flex items-center"
          >
            <Clock className="w-4 h-4 mr-2 text-primary" /> Daily Drop Time (24h Format)
          </label>
          <input
            id="release-time-input"
            type="time"
            value={releaseTime}
            onChange={(e) => setReleaseTime(e.target.value)}
            required
            className="w-full sm:w-64 bg-surface-container border border-border px-4 py-2.5 rounded-xl text-cream font-mono text-sm focus:outline-none focus:border-primary transition"
          />
          <p className="text-[11px] text-muted/70 mt-2 leading-relaxed">
            Default is 19:00 (7:00 PM IST). Automated pg_cron will unveil the next queued track at this precise instant.
          </p>
        </div>

        <div>
          <label
            htmlFor="timezone-input"
            className="block text-xs font-mono uppercase tracking-wider text-muted font-semibold mb-2 flex items-center"
          >
            <Globe className="w-4 h-4 mr-2 text-amber" /> Reference Timezone
          </label>
          <input
            id="timezone-input"
            type="text"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            placeholder="Asia/Kolkata"
            spellCheck={false}
            required
            className="w-full sm:w-64 bg-surface-container border border-border px-4 py-2.5 rounded-xl text-cream font-mono text-xs focus:outline-none focus:border-primary transition"
          />
          <p className="text-[11px] text-muted/70 mt-2 leading-relaxed">
            IANA timezone identifier used to anchor calendar day rollover and daily push dispatch.
          </p>
        </div>

        <div className="flex items-start justify-between gap-4 p-4 rounded-2xl bg-surface-container border border-border-subtle">
          <div className="flex items-start space-x-3">
            <Shield className="w-4 h-4 text-primary shrink-0 mt-0.5" />
            <div>
              <label htmlFor="allow-explicit-toggle" className="text-xs font-semibold text-cream block cursor-pointer">
                Allow Explicit Tracks
              </label>
              <p className="text-[11px] text-muted/80 mt-0.5 leading-relaxed">
                When off, the Supabase <code className="font-mono">submit_song</code> RPC rejects tracks marked explicit by the catalog provider.
              </p>
            </div>
          </div>
          <input
            id="allow-explicit-toggle"
            type="checkbox"
            checked={allowExplicit}
            onChange={(e) => setAllowExplicit(e.target.checked)}
            className="mt-1 h-4 w-4 accent-[#D87D4A] cursor-pointer"
          />
        </div>

        <div className="p-4 rounded-2xl bg-surface-container/70 border border-border-subtle flex items-start space-x-3 text-xs text-muted">
          <BellRing className="w-4 h-4 text-amber shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <span className="font-semibold text-cream block mb-0.5">Automated Ritual Pipeline</span>
            When the release hour strikes, the Supabase stored procedure marks the song as published and invokes the Expo push dispatcher.
          </div>
        </div>

        <button
          type="submit"
          disabled={isSaving}
          className="px-6 py-2.5 rounded-full bg-primary hover:bg-primary-hover text-white text-xs font-semibold tracking-wide transition flex items-center shadow-sm disabled:opacity-50"
        >
          <Save className="w-4 h-4 mr-2" />
          {isSaving ? 'Saving...' : 'Save Configuration'}
        </button>
      </form>
    </div>
  );
}
