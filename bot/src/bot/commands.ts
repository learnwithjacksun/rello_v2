export const PUBLIC_COMMANDS = [
  ['start', 'Start or link your account'], ['help', 'How to use Rello'], ['settings', 'Keys, timezone and account'],
  ['dashboard', 'Account overview'], ['accounts', 'Connected social accounts'], ['search', 'Search content'],
  ['profile', 'Creator profile'], ['videos', "Creator's recent videos"], ['download', 'Download a video to Telegram'],
  ['import', 'Import a video to your library'], ['library', 'Imported media'], ['publish', 'Publish a video'],
  ['schedule', 'Schedule a post'], ['queue', 'Scheduled posts'], ['recent', 'Recent activity'],
  ['connect', 'Add a publishing account'], ['setkey', 'Set your Omkar API key'], ['timezone', 'Set timezone'],
  ['workspaces', 'Workspaces'], ['cancel', 'Cancel current action'], ['disconnect', 'Disconnect Telegram'],
] as const;

export const ADMIN_COMMANDS = [
  ['admin', 'Admin menu'], ['admin_stats', 'Usage statistics'], ['admin_users', 'Recent users'],
  ['admin_delete', 'Delete a user and all their data'], ['admin_probe', 'Test a download link from the server'],
] as const;

const toList = (c: readonly (readonly [string, string])[]) => c.map(([command, description]) => ({ command, description }));
export const publicList = () => toList(PUBLIC_COMMANDS);
export const adminList = () => toList([...PUBLIC_COMMANDS, ...ADMIN_COMMANDS]);
