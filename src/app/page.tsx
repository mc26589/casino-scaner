'use client';

import { useState, useEffect, useRef, useMemo } from 'react';

// Interfaces for our app logic
interface CaughtDomain {
  domain: string;
  timestamp: string;
  dateLive?: string;
  registrar?: string;
  registrantName?: string;
  registrantEmail?: string;
  platform?: string;
  license?: string;
  providers?: string;
  affiliateLink?: string;
}

// CertStream message interface based on official structure
interface CertStreamMessage {
  message_type: string;
  data: {
    leaf_cert: {
      all_domains: string[];
    };
    seen: number;
  };
}

const CASINO_REGEX = /casino|poker|roulette|blackjack|baccarat|sportsbook|gamble|gambling|betting|1xbet|(?:^|[-.0-9])(bet|bets|slot|slots|win|wins|winner|spin|spins|vegas|crypto)(?:$|[-.0-9])/i;

export default function Home() {
  const [activeTab, setActiveTab] = useState<'live' | 'database'>('live');
  const [domains, setDomains] = useState<CaughtDomain[]>([]);
  const [dbDomains, setDbDomains] = useState<CaughtDomain[]>([]);
  const [isLoadingDb, setIsLoadingDb] = useState(false);
  const [isCleaning, setIsCleaning] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Streaming sync state
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState('');
  const [syncProgress, setSyncProgress] = useState<{ scanned: number; total: number; added: number; blacklisted: number } | null>(null);

  // Database filtering & sorting state
  const [dbSearchQuery, setDbSearchQuery] = useState('');
  const [sortConfig, setSortConfig] = useState<{ key: keyof CaughtDomain; direction: 'asc' | 'desc' } | null>({ key: 'timestamp', direction: 'desc' });
  const [columnFilters, setColumnFilters] = useState({
    domain: '',
    registrar: '',
    registrantEmail: '',
    dateLive: ''
  });

  // Use a ref to keep track of processed domains to avoid duplicates
  const processedDomains = useRef<Set<string>>(new Set());
  // Ref for the websocket connection
  const ws = useRef<WebSocket | null>(null);

  useEffect(() => {
    connectWebSocket();
    return () => {
      if (ws.current) {
        ws.current.close();
      }
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'database' && dbDomains.length === 0) {
      fetchDatabaseDomains();
    }
  }, [activeTab]);

  const fetchDatabaseDomains = async () => {
    setIsLoadingDb(true);
    try {
      const response = await fetch('/api/get-domains');
      const data = await response.json();
      if (data.success) {
        setDbDomains(data.domains);
      }
    } catch (error) {
      console.error('Error fetching database:', error);
    } finally {
      setIsLoadingDb(false);
    }
  };

  const connectWebSocket = () => {
    if (ws.current && ws.current.readyState === WebSocket.OPEN) return;

    ws.current = new WebSocket('wss://certstream.calidog.io/');

    ws.current.onopen = () => {
      setIsConnected(true);
    };

    ws.current.onmessage = (event) => {
      try {
        const message: CertStreamMessage = JSON.parse(event.data);

        if (message.message_type === 'certificate_update') {
          const allDomains = message.data.leaf_cert.all_domains;

          allDomains.forEach((domain) => {
            const cleanDomain = domain.replace('*.', '');
            if (processedDomains.current.has(cleanDomain)) return;

            if (CASINO_REGEX.test(cleanDomain)) {
              processedDomains.current.add(cleanDomain);

              const now = new Date();
              const timestamp = now.toISOString();
              const datePart = now.toISOString().split('T')[0];

              const caughtDomain: CaughtDomain = {
                domain: cleanDomain,
                timestamp: now.toLocaleString(),
                dateLive: datePart
              };

              setDomains((prev) => [caughtDomain, ...prev].slice(0, 500));
              saveToGoogleSheets(cleanDomain, timestamp, datePart);
            }
          });
        }
      } catch (error) {
        console.error('Error parsing CertStream message:', error);
      }
    };

    ws.current.onclose = () => {
      setIsConnected(false);
      setTimeout(connectWebSocket, 5000);
    };

    ws.current.onerror = () => {
      ws.current?.close();
    };
  };

  const saveToGoogleSheets = async (domain: string, timestamp: string, liveDate?: string) => {
    try {
      await fetch('/api/save-domain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain, timestamp, liveDate }),
      });
    } catch (error) {
      console.error('API Error saving to Google Sheets:', error);
    }
  };

  const syncHistoricalData = async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    setSyncStatus('Initiating sync process...');
    setSyncProgress(null);

    try {
      const response = await fetch('/api/sync-history', { method: 'POST' });
      if (!response.body) throw new Error('No body in response');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n').filter(Boolean);

        for (const line of lines) {
          try {
            const data = JSON.parse(line);
            if (data.type === 'status') {
              setSyncStatus(data.message);
            } else if (data.type === 'progress') {
              setSyncStatus(data.message);
              setSyncProgress({ scanned: data.scanned, total: data.total, added: data.added, blacklisted: data.blacklisted });
            } else if (data.type === 'done') {
              setSyncStatus(data.message);
              setSyncProgress(null);
              fetchDatabaseDomains();
            } else if (data.type === 'error') {
              setSyncStatus('Error: ' + data.message);
              setSyncProgress(null);
              alert(data.message);
            }
          } catch (e) {
            // Ignore raw parsing errors
          }
        }
      }
    } catch (error) {
      console.error('Error starting sync:', error);
      setSyncStatus('Failed to start sync process.');
    } finally {
      setTimeout(() => {
        setIsSyncing(false);
        setSyncStatus('');
        setSyncProgress(null);
      }, 5000);
    }
  };

  const cleanupInactiveDomains = async () => {
    setIsCleaning(true);
    try {
      alert('Activity check started. Processing top 20 domains...');
      const response = await fetch('/api/cleanup-inactive', { method: 'POST' });
      const data = await response.json();
      alert(data.message || 'Cleanup complete.');
      fetchDatabaseDomains();
    } catch (error) {
      console.error('Error cleaning inactive domains:', error);
      alert('Failed to run activity check.');
    } finally {
      setIsCleaning(false);
    }
  };

  const handleSort = (key: keyof CaughtDomain) => {
    let direction: 'asc' | 'desc' = 'asc';
    if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc';
    }
    setSortConfig({ key, direction });
  };

  const handleColumnFilterChange = (key: keyof typeof columnFilters, value: string) => {
    setColumnFilters(prev => ({ ...prev, [key]: value }));
  };

  const filteredLiveDomains = domains.filter((d) =>
    d.domain.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const processedDbDomains = useMemo(() => {
    // Apply filters
    let filtered = dbDomains.filter((d) => {
      const matchesSearch = !dbSearchQuery ||
        d.domain.toLowerCase().includes(dbSearchQuery.toLowerCase()) ||
        (d.registrar || '').toLowerCase().includes(dbSearchQuery.toLowerCase()) ||
        (d.registrantEmail || '').toLowerCase().includes(dbSearchQuery.toLowerCase());

      const matchesDomain = !columnFilters.domain || d.domain.toLowerCase().includes(columnFilters.domain.toLowerCase());
      const matchesRegistrar = !columnFilters.registrar || (d.registrar || '').toLowerCase().includes(columnFilters.registrar.toLowerCase());
      const matchesEmail = !columnFilters.registrantEmail || (d.registrantEmail || '').toLowerCase().includes(columnFilters.registrantEmail.toLowerCase());
      const matchesDate = !columnFilters.dateLive || (d.dateLive || '').includes(columnFilters.dateLive);

      return matchesSearch && matchesDomain && matchesRegistrar && matchesEmail && matchesDate;
    });

    // Apply sorting
    if (sortConfig) {
      filtered.sort((a, b) => {
        const aVal = (a[sortConfig.key] || '').toString();
        const bVal = (b[sortConfig.key] || '').toString();
        if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
        if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
        return 0;
      });
    }

    return filtered;
  }, [dbDomains, dbSearchQuery, columnFilters, sortConfig]);

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 p-4 md:p-8 font-sans">
      <div className="max-w-7xl mx-auto">

        {/* Header Section */}
        <header className="mb-8 flex flex-col md:flex-row justify-between items-center gap-4 bg-gray-900 p-6 rounded-2xl shadow-xl border border-gray-800">
          <div>
            <h1 className="text-3xl font-bold bg-gradient-to-r from-emerald-400 to-cyan-400 bg-clip-text text-transparent">
              Casino Domain Scanner
            </h1>
            <p className="text-gray-400 mt-2 text-sm">
              Real-time feed & historical database of gambling certificates.
            </p>
          </div>
          <div className="flex flex-col items-end gap-3">
            <div className="flex items-center gap-3 bg-gray-950 px-4 py-2 rounded-full border border-gray-800">
              <span className="relative flex h-3 w-3">
                {isConnected ? (
                  <>
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500"></span>
                  </>
                ) : (
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-red-500"></span>
                )}
              </span>
              <span className="text-sm font-medium">
                {isConnected ? 'LIVE' : 'DISCONNECTED'}
              </span>
            </div>
            <div className="flex flex-col items-end gap-1">
              <button
                onClick={syncHistoricalData}
                disabled={isSyncing}
                className={`px-4 py-2 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 border border-emerald-500/50 rounded-lg text-sm transition-colors ${isSyncing ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                {isSyncing ? '⏳ Syncing...' : '🔄 Full Sync'}
              </button>
              {syncProgress && (
                <div className="w-full max-w-[280px] mt-2">
                  <div className="w-full bg-gray-800 rounded-full h-1.5 mb-1">
                    <div className="bg-emerald-500 h-1.5 rounded-full transition-all" style={{ width: `${Math.round((syncProgress.scanned / syncProgress.total) * 100)}%` }}></div>
                  </div>
                  <div className="flex justify-between text-[10px] font-mono text-gray-500">
                    <span>✅ {syncProgress.added}</span>
                    <span>🚫 {syncProgress.blacklisted}</span>
                    <span>{syncProgress.scanned}/{syncProgress.total}</span>
                  </div>
                </div>
              )}
              {syncStatus && (
                <div className="text-xs text-emerald-400/80 font-mono mt-1 max-w-[280px] text-right break-words">
                  {syncStatus}
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Tabs System */}
        <div className="flex gap-1 bg-gray-900 p-1 rounded-xl mb-6 w-full max-w-md border border-gray-800">
          <button
            onClick={() => setActiveTab('live')}
            className={`flex-1 py-2 px-4 rounded-lg text-sm font-medium transition-all ${activeTab === 'live' ? 'bg-emerald-500 text-white shadow-lg' : 'text-gray-400 hover:text-white'
              }`}
          >
            Live Monitor
          </button>
          <button
            onClick={() => setActiveTab('database')}
            className={`flex-1 py-2 px-4 rounded-lg text-sm font-medium transition-all ${activeTab === 'database' ? 'bg-emerald-500 text-white shadow-lg' : 'text-gray-400 hover:text-white'
              }`}
          >
            Sheets Database ({dbDomains.length})
          </button>
        </div>

        {activeTab === 'live' ? (
          <>
            <div className="mb-6 flex flex-col md:flex-row gap-4 items-center justify-between">
              <div className="relative w-full md:w-96">
                <input
                  type="text"
                  placeholder="Filter current view..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-4 pr-4 py-3 bg-gray-900 border border-gray-800 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
                />
              </div>
              <div className="bg-gray-900 px-4 py-2 rounded-xl border border-gray-800 text-sm font-mono">
                Hits: <span className="text-emerald-400">{domains.length}</span>
              </div>
            </div>

            <div className="bg-gray-900 rounded-2xl border border-gray-800 overflow-hidden shadow-2xl">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-gray-950/50 text-gray-400 text-xs uppercase tracking-widest border-b border-gray-800">
                      <th className="px-6 py-5 font-bold">Domain Name</th>
                      <th className="px-6 py-5 font-bold text-right">Detected At</th>
                      <th className="px-6 py-5 font-bold text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800">
                    {filteredLiveDomains.length > 0 ? (
                      filteredLiveDomains.map((item, index) => (
                        <tr key={index} className="hover:bg-gray-800/50 transition-colors animate-in fade-in slide-in-from-top-1">
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-3">
                              <a
                                href={`https://${item.domain}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-emerald-400 font-mono font-medium hover:text-emerald-300 hover:underline decoration-emerald-500/30 underline-offset-4 transition-all"
                              >
                                {item.domain}
                              </a>
                              <svg className="w-3 h-3 text-gray-600" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
                            </div>
                          </td>
                          <td className="px-6 py-4 text-gray-500 text-sm text-right font-mono">{item.timestamp}</td>
                          <td className="px-6 py-4 text-emerald-500/50 text-xs text-right italic">Saved to Sheets</td>
                        </tr>
                      ))
                    ) : (
                      <tr><td colSpan={3} className="px-6 py-12 text-center text-gray-600 italic">Listening for new casino domains...</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="mb-6 flex flex-col lg:flex-row gap-4 items-center justify-between">
              <div className="relative w-full lg:w-96">
                <input
                  type="text"
                  placeholder="Global database search..."
                  value={dbSearchQuery}
                  onChange={(e) => setDbSearchQuery(e.target.value)}
                  className="w-full pl-4 pr-4 py-3 bg-gray-900 border border-emerald-500/20 rounded-xl focus:ring-2 focus:ring-emerald-500 outline-none transition-all placeholder-gray-600"
                />
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={cleanupInactiveDomains}
                  disabled={isCleaning}
                  className="px-6 py-3 bg-red-500/10 text-red-500 hover:bg-red-500/20 rounded-xl border border-red-500/50 transition-all font-medium flex items-center gap-2 disabled:opacity-50"
                >
                  {isCleaning ? <span className="animate-spin text-lg">⏳</span> : '🗑️'} Cleanup Inactive
                </button>
                <button
                  onClick={fetchDatabaseDomains}
                  className="px-6 py-3 bg-emerald-500 text-white rounded-xl shadow-lg shadow-emerald-500/20 hover:bg-emerald-400 transition-all font-medium flex items-center gap-2"
                >
                  {isLoadingDb ? <span className="animate-spin">🌀</span> : '↻'} Refresh
                </button>
              </div>
            </div>

            <div className="bg-gray-900 rounded-2xl border border-gray-800 overflow-hidden shadow-2xl">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="bg-gray-950/50 text-gray-400 text-xs uppercase tracking-widest border-b border-gray-800">
                      <th className="px-6 py-4 cursor-pointer hover:text-emerald-400 transition-colors" onClick={() => handleSort('domain')}>
                        Domain {sortConfig?.key === 'domain' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                        <input
                          className="block mt-2 w-full bg-gray-950 border border-gray-800 rounded px-2 py-1 text-[10px] normal-case font-normal text-gray-300"
                          placeholder="Filter..."
                          value={columnFilters.domain}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => handleColumnFilterChange('domain', e.target.value)}
                        />
                      </th>
                      <th className="px-6 py-4 cursor-pointer hover:text-emerald-400 transition-colors" onClick={() => handleSort('dateLive')}>
                        Date Live {sortConfig?.key === 'dateLive' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                        <input
                          className="block mt-2 w-full bg-gray-950 border border-gray-800 rounded px-2 py-1 text-[10px] normal-case font-normal text-gray-300"
                          placeholder="YYYY-MM-DD"
                          value={columnFilters.dateLive}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => handleColumnFilterChange('dateLive', e.target.value)}
                        />
                      </th>
                      <th className="px-6 py-4 cursor-pointer hover:text-emerald-400 transition-colors" onClick={() => handleSort('registrar')}>
                        Registrar {sortConfig?.key === 'registrar' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                        <input
                          className="block mt-2 w-full bg-gray-950 border border-gray-800 rounded px-2 py-1 text-[10px] normal-case font-normal text-gray-300"
                          placeholder="Filter..."
                          value={columnFilters.registrar}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => handleColumnFilterChange('registrar', e.target.value)}
                        />
                      </th>
                      <th className="px-6 py-4 cursor-pointer hover:text-emerald-400 transition-colors" onClick={() => handleSort('registrantEmail')}>
                        Email {sortConfig?.key === 'registrantEmail' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                        <input
                          className="block mt-2 w-full bg-gray-950 border border-gray-800 rounded px-2 py-1 text-[10px] normal-case font-normal text-gray-300"
                          placeholder="Filter..."
                          value={columnFilters.registrantEmail}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => handleColumnFilterChange('registrantEmail', e.target.value)}
                        />
                      </th>
                      <th className="px-6 py-4">
                        Platform
                      </th>
                      <th className="px-6 py-4">
                        License
                      </th>
                      <th className="px-6 py-4 text-center">
                        Affiliate
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800">
                    {isLoadingDb ? (
                      <tr><td colSpan={7} className="px-6 py-16 text-center text-gray-500 font-mono tracking-widest animate-pulse">SYNCHRONIZING WITH GOOGLE SHEETS...</td></tr>
                    ) : processedDbDomains.length > 0 ? (
                      processedDbDomains.map((item, index) => (
                        <tr key={index} className="hover:bg-emerald-500/5 transition-colors group">
                          <td className="px-6 py-4">
                            <a
                              href={`https://${item.domain}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-semibold text-emerald-400 font-mono tracking-tight hover:text-emerald-300 hover:underline decoration-emerald-500/30 underline-offset-4 transition-all"
                            >
                              {item.domain}
                            </a>
                          </td>
                          <td className="px-6 py-4 text-gray-400 font-mono">{item.dateLive}</td>
                          <td className="px-6 py-4 text-gray-300">{item.registrar}</td>
                          <td className="px-6 py-4 text-gray-500 font-mono text-xs">{item.registrantEmail}</td>
                          <td className="px-6 py-4">
                            {item.platform ? (
                              <span className="px-2 py-1 bg-purple-500/10 text-purple-400 border border-purple-500/30 rounded-lg text-xs font-medium">
                                {item.platform}
                              </span>
                            ) : (
                              <span className="text-gray-700">—</span>
                            )}
                          </td>
                          <td className="px-6 py-4">
                            {item.license ? (
                              <span className="px-2 py-1 bg-amber-500/10 text-amber-400 border border-amber-500/30 rounded-lg text-xs font-medium">
                                {item.license}
                              </span>
                            ) : (
                              <span className="text-gray-700">—</span>
                            )}
                          </td>
                          <td className="px-6 py-4 text-center">
                            {item.affiliateLink ? (
                              <a
                                href={item.affiliateLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-1 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 border border-emerald-500/30 rounded-lg text-xs transition-colors"
                                title={item.affiliateLink}
                              >
                                🤝 Link
                              </a>
                            ) : (
                              <span className="text-gray-700">—</span>
                            )}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr><td colSpan={7} className="px-6 py-16 text-center text-gray-600 italic">No matching records found.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
