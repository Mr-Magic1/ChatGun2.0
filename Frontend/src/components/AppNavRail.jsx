import {
  BrainIcon,
  ChartIcon,
  ChatIcon,
  CommandIcon,
  MonitorIcon,
  MoonIcon,
  PlaybookIcon,
  PlugIcon,
  SettingsIcon,
  ShieldIcon,
  SidebarIcon,
  SunIcon,
} from "./Icons.jsx";

const NAV_ITEMS = [
  { id: "chats", label: "Chats", Icon: ChatIcon },
  { id: "dashboards", label: "Dashboards", Icon: ChartIcon },
  { id: "approvals", label: "Approvals", Icon: ShieldIcon },
  { id: "memory", label: "Memory", Icon: BrainIcon },
  { id: "playbooks", label: "Playbooks", Icon: PlaybookIcon, phase: "P5" },
  { id: "mcp", label: "MCP Servers", Icon: PlugIcon, phase: "P5" },
  { id: "settings", label: "Settings", Icon: SettingsIcon },
];

export default function AppNavRail({
  activeView,
  onSelectView,
  collapsed,
  onToggleCollapse,
  pendingApprovalsCount = 0,
  theme,
  onCycleTheme,
  onOpenPalette,
}) {
  const ThemeIcon = theme === "dark" ? MoonIcon : theme === "light" ? SunIcon : MonitorIcon;
  const themeLabel =
    theme === "dark" ? "Theme: Dark" : theme === "light" ? "Theme: Light" : "Theme: System";

  return (
    <nav
      aria-label="Primary workspace navigation"
      className={`hidden shrink-0 flex-col border-r border-slate-200 bg-white transition-[width] duration-200 dark:border-slate-800 dark:bg-slate-900 md:flex ${
        collapsed ? "w-14" : "w-48"
      }`}
    >
      <div className="flex h-14 items-center justify-between border-b border-slate-200 px-3 dark:border-slate-800">
        {!collapsed && (
          <div className="flex items-center gap-2 overflow-hidden">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-xs font-bold text-white dark:bg-slate-100 dark:text-slate-900">
              C
            </span>
            <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
              ChatGun
            </span>
          </div>
        )}
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? "Expand navigation rail" : "Collapse navigation rail"}
          title={collapsed ? "Expand navigation" : "Collapse navigation"}
          className={`rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 cursor-pointer ${
            collapsed ? "mx-auto" : ""
          }`}
        >
          <SidebarIcon />
        </button>
      </div>

      <div className="flex-1 space-y-1 p-2">
        {NAV_ITEMS.map(({ id, label, Icon, phase }) => {
          const isActive = activeView === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectView(id)}
              aria-current={isActive ? "page" : undefined}
              title={collapsed ? label : undefined}
              className={`relative flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs font-medium transition cursor-pointer ${
                isActive
                  ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              } ${collapsed ? "justify-center" : ""}`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed && <span className="truncate">{label}</span>}
              {id === "approvals" && pendingApprovalsCount > 0 && (
                <span
                  className={`flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white ${
                    collapsed ? "absolute right-1 top-1" : "ml-auto"
                  }`}
                >
                  {pendingApprovalsCount}
                </span>
              )}
              {!collapsed && phase && !(id === "approvals" && pendingApprovalsCount > 0) && (
                <span
                  className={`ml-auto rounded px-1 py-0.5 text-[9px] font-semibold ${
                    isActive
                      ? "bg-white/20 text-white dark:bg-slate-900/15 dark:text-slate-900"
                      : "bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500"
                  }`}
                >
                  {phase}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="space-y-1 border-t border-slate-200 p-2 dark:border-slate-800">
        <button
          type="button"
          onClick={onOpenPalette}
          title="Command palette (Ctrl+K)"
          aria-label="Open command palette"
          className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 cursor-pointer ${
            collapsed ? "justify-center" : ""
          }`}
        >
          <CommandIcon className="h-4 w-4 shrink-0" />
          {!collapsed && (
            <>
              <span className="truncate">Command</span>
              <kbd className="ml-auto rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
                Ctrl K
              </kbd>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onCycleTheme}
          title={themeLabel}
          aria-label={themeLabel}
          className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 cursor-pointer ${
            collapsed ? "justify-center" : ""
          }`}
        >
          <ThemeIcon className="h-4 w-4 shrink-0" />
          {!collapsed && <span className="truncate">{themeLabel}</span>}
        </button>
      </div>
    </nav>
  );
}
