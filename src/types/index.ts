export interface SshTunnelConfig {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  authType: 'password' | 'keyFile' | 'agent';
  password?: string;
  keyPath?: string;
  passphrase?: string;
}

export interface HttpTunnelConfig {
  enabled: boolean;
  url: string;
  accessKey?: string;
  httpUser?: string;
  httpPassword?: string;
  rejectUnauthorized?: boolean;
}

export interface ConnectionConfig {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  password?: string;
  database?: string;
  charset: string;
  ssl?: boolean;
  ssh?: SshTunnelConfig;
  httpTunnel?: HttpTunnelConfig;
  createdAt?: string;
}

export type DbObjectType = 
  | 'DATABASE'
  | 'TABLE' 
  | 'VIEW' 
  | 'PROCEDURE' 
  | 'FUNCTION'
  | 'TRIGGER' 
  | 'EVENT';

export interface DbObjectItem {
  name: string;
  type: DbObjectType;
  extraInfo?: string;
  parentTable?: string;
}

export interface ColumnInfo {
  columnName: string;
  position: number;
  fieldType: string;
  isNullable: boolean;
  defaultValue?: string | null;
  isPrimaryKey: boolean;
  isAutoIncrement: boolean;
  isUnique: boolean;
  comment?: string;
  collation?: string;
  extra?: string;
}

export interface TableIndexInfo {
  name: string;
  unique: boolean;
  fields: string[];
  type: string;
}

export interface ForeignKeyInfo {
  name: string;
  column: string;
  referencedTable: string;
  referencedColumn: string;
  updateRule?: string;
  deleteRule?: string;
}

export interface TableDetails {
  tableName: string;
  database: string;
  engine?: string;
  rows?: number;
  columns: ColumnInfo[];
  indices: TableIndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  triggers: { name: string; event: string; timing: string }[];
  ddl: string;
}

export interface ColumnMetadata {
  name: string;
  orgName: string;
  table: string;
  orgTable: string;
  db: string;
  type?: number;
  flags?: number;
  isPrimary?: boolean;
}

export interface QueryResult {
  columns: string[];
  fieldsMeta?: ColumnMetadata[];
  rows: Record<string, any>[];
  rowCount: number;
  affectedRows?: number;
  insertId?: number | string;
  executionTimeMs: number;
  sql: string;
  hasMore?: boolean;
}

export interface UpdateCellParams {
  db?: string;
  table: string;
  column: string;
  newValue: any;
  oldRow: Record<string, any>;
  fieldsMeta?: ColumnMetadata[];
}

export interface UpdateCellResult {
  affectedRows: number;
  changedRows?: number;
  sql: string;
  primaryKeysUsed: string[];
  usedStrategy: 'primary_key' | 'full_row_match';
  resolvedValue?: any;
}

export interface DeleteRowParams {
  db?: string;
  table: string;
  row: Record<string, any>;
  fieldsMeta?: ColumnMetadata[];
}

export interface DeleteRowResult {
  affectedRows: number;
  sql: string;
  primaryKeysUsed: string[];
  usedStrategy: 'primary_key' | 'full_row_match';
}

export interface InsertRowParams {
  db?: string;
  table: string;
  values: Record<string, any>;
  fieldsMeta?: ColumnMetadata[];
}

export interface InsertRowResult {
  affectedRows: number;
  insertId?: number | string;
  sql: string;
  insertedRow: Record<string, any>;
}

export interface QueryTab {
  id: string;
  title: string;
  sql: string;
  result: QueryResult | null;
  isRunning: boolean;
  error: string | null;
  activeResultTab: 'grid' | 'messages' | 'history';
}

export interface QueryHistoryItem {
  id: string;
  sql: string;
  timestamp: string;
  createdAt?: number;
  durationMs: number;
  status: 'success' | 'error';
  rowCount?: number;
  error?: string;
  database?: string;
  connectionId?: string;
  connectionName?: string;
  isFavorite?: boolean;
}

export interface IpcResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface AppSettings {
  lastActiveConnectionId?: string | null;
  lastActiveDatabase?: string | null;
  autoConnectOnStartup?: boolean;
}

export interface SchemaColumnDetail {
  name: string;
  type: string;
  dataType: string;
  isPrimary: boolean;
  isNullable: boolean;
  isAutoIncrement: boolean;
  comment?: string;
}

export interface SchemaObjects {
  databases: string[];
  currentDatabase: string | null;
  tables: string[];
  views: string[];
  procedures: { name: string; inputs: number; outputs: number; inputParams?: string[] }[];
  functions: { name: string; returnType?: string }[];
  triggers: { name: string; table: string; event: string; timing: string }[];
  events: string[];
  columnsByTable: Record<string, string[]>;
  columnsDetailsByTable?: Record<string, SchemaColumnDetail[]>;
}

export interface DumpOptions {
  outputPath: string;
  includeStructure: boolean;
  includeData: boolean;
  includeViews: boolean;
  includeProcedures: boolean;
  includeTriggers: boolean;
  includeForeignKeys: boolean;
  selectedTables: string[];
  batchCommitSize?: number;
}

export interface DumpProgress {
  stage: string;
  currentTable?: string;
  totalTables?: number;
  currentTableIndex?: number;
  rowsExported?: number;
  totalRowsInTable?: number;
  percentage: number;
  message: string;
}

export interface ImportOptions {
  filePath: string;
  stopOnError: boolean;
}

export interface ImportErrorItem {
  statementIndex: number;
  statementSnippet: string;
  error: string;
  lineNumber: number;
}

export interface ImportProgress {
  bytesProcessed: number;
  totalBytes: number;
  percentage: number;
  statementsExecuted: number;
  errorsCount: number;
  currentStatementSnippet: string;
  message: string;
}

export interface ImportResult {
  success: boolean;
  totalStatements: number;
  executedStatements: number;
  errorsCount: number;
  errors: ImportErrorItem[];
  durationMs: number;
}

// Schema Diff / Metadata Comparison types
export type DiffStatus = 'missing_in_target' | 'extra_in_target' | 'different' | 'identical';

export interface ColumnDiffItem {
  name: string;
  status: 'added' | 'removed' | 'modified';
  sourceCol?: ColumnInfo;
  targetCol?: ColumnInfo;
  details: string[];
  alterClause: string;
}

export interface IndexDiffItem {
  name: string;
  status: 'added' | 'removed' | 'modified';
  sourceIndex?: TableIndexInfo;
  targetIndex?: TableIndexInfo;
  alterClause: string;
}

export interface ForeignKeyDiffItem {
  name: string;
  status: 'added' | 'removed' | 'modified';
  sourceFk?: ForeignKeyInfo;
  targetFk?: ForeignKeyInfo;
  dropSql: string;
  addSql: string;
}

export interface TableDiffItem {
  name: string;
  status: DiffStatus;
  sourceTable?: any;
  targetTable?: any;
  columnDiffs: ColumnDiffItem[];
  indexDiffs: IndexDiffItem[];
  fkDiffs: ForeignKeyDiffItem[];
  optionsDiff: {
    engineChanged: boolean;
    sourceEngine?: string;
    targetEngine?: string;
    collationChanged: boolean;
    sourceCollation?: string;
    targetCollation?: string;
    commentChanged: boolean;
    sourceComment?: string;
    targetComment?: string;
  };
  createSql?: string;
  dropSql?: string;
}

export interface GenericObjectDiffItem {
  name: string;
  type: 'VIEW' | 'PROCEDURE' | 'FUNCTION' | 'TRIGGER' | 'EVENT';
  status: DiffStatus;
  sourceDdl?: string;
  targetDdl?: string;
  createSql?: string;
  dropSql?: string;
}

export interface SchemaDiffResult {
  sourceConnectionName: string;
  targetConnectionName: string;
  sourceDb: string;
  targetDb: string;
  tables: TableDiffItem[];
  views: GenericObjectDiffItem[];
  procedures: GenericObjectDiffItem[];
  functions: GenericObjectDiffItem[];
  triggers: GenericObjectDiffItem[];
  events: GenericObjectDiffItem[];
  summary: {
    totalDifferences: number;
    missingInTarget: number;
    extraInTarget: number;
    modified: number;
    identical: number;
  };
}

export interface DiffCompareOptions {
  ignoreComments?: boolean;
  ignoreCollation?: boolean;
  ignoreCase?: boolean;
}

export interface MigrationScriptOptions {
  selectedTables?: Record<string, boolean>;
  selectedViews?: Record<string, boolean>;
  selectedProcedures?: Record<string, boolean>;
  selectedFunctions?: Record<string, boolean>;
  selectedTriggers?: Record<string, boolean>;
  selectedEvents?: Record<string, boolean>;
  includeDropTables?: boolean;
  includeDropColumns?: boolean;
  includeDropIndexes?: boolean;
  includeDropForeignKeys?: boolean;
  includeDropRoutines?: boolean;
  includeDropTriggers?: boolean;
  includeDropEvents?: boolean;
  forceRecreateSelected?: boolean;
  targetDatabaseOverride?: string;
}

export interface SchemaCompareRequest {
  sourceConfig: ConnectionConfig;
  sourceDatabase: string;
  targetConfig: ConnectionConfig;
  targetDatabase: string;
  options?: DiffCompareOptions;
  useCachedSnapshots?: boolean;
}

export interface CompareProgress {
  stage: 'connect_source' | 'inspect_source' | 'connect_target' | 'inspect_target' | 'diffing' | 'complete';
  percentage: number;
  message: string;
}

export interface MigrationProgress {
  totalStatements: number;
  executedStatements: number;
  percentage: number;
  currentStatementSnippet: string;
  errorsCount: number;
  message: string;
}

export interface MigrationExecutionResult {
  success: boolean;
  statementsExecuted: number;
  errors: { statementSnippet: string; error: string }[];
  durationMs: number;
}

export interface ElectronAPI {
  // Connection management
  getSavedConnections: () => Promise<ConnectionConfig[]>;
  saveConnection: (config: ConnectionConfig) => Promise<ConnectionConfig>;
  deleteConnection: (id: string) => Promise<boolean>;
  testConnection: (config: ConnectionConfig) => Promise<IpcResponse<{ message: string; pingMs: number; serverVersion?: string }>>;
  testSshTunnel: (config: SshTunnelConfig) => Promise<IpcResponse<{ message: string; pingMs: number; banner?: string }>>;
  selectSshKeyFile: () => Promise<string | null>;
  connect: (config: ConnectionConfig) => Promise<IpcResponse<{ database: string }>>;
  disconnect: () => Promise<IpcResponse<boolean>>;
  getConnectionStatus: () => Promise<{ isConnected: boolean; config: ConnectionConfig | null }>;
  
  // App settings & persistence
  getAppSettings: () => Promise<AppSettings>;
  saveAppSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  
  // Databases / Multi-schema navigation
  getDatabases: () => Promise<IpcResponse<string[]>>;
  switchDatabase: (databaseName: string) => Promise<IpcResponse<string>>;
  createDatabase: (options: { name: string; charset?: string; collation?: string }) => Promise<IpcResponse<{ database: string }>>;
  dropDatabase: (databaseName: string) => Promise<IpcResponse<boolean>>;

  // Metadata
  getSchemaObjects: () => Promise<IpcResponse<SchemaObjects>>;
  getTableDetails: (tableName: string) => Promise<IpcResponse<TableDetails>>;
  getObjectDdl: (type: string, name: string) => Promise<IpcResponse<{ ddl: string; name: string; type: string }>>;
  
  // Query & Script execution
  executeQuery: (sql: string, maxRows?: number) => Promise<IpcResponse<QueryResult>>;
  executeScript: (script: string) => Promise<IpcResponse<{ statementsExecuted: number; results: QueryResult[] }>>;
  updateCell: (params: UpdateCellParams) => Promise<IpcResponse<UpdateCellResult>>;
  deleteRow: (params: DeleteRowParams) => Promise<IpcResponse<DeleteRowResult>>;
  insertRow: (params: InsertRowParams) => Promise<IpcResponse<InsertRowResult>>;
  
  // File dialogs & utilities
  saveSqlFile: (content: string, defaultPath?: string) => Promise<boolean>;
  openSqlFile: () => Promise<{ content: string; filePath: string } | null>;
  exportData: (data: string | number[], defaultFilename: string, type: 'csv' | 'json' | 'sql' | 'xlsx') => Promise<boolean>;

  // Database Dump / Export
  selectDumpFile: (defaultFilename?: string) => Promise<string | null>;
  startDump: (options: DumpOptions) => Promise<IpcResponse<{ filePath: string; totalStatements: number; durationMs: number }>>;
  cancelDump: () => Promise<{ success: boolean }>;
  showItemInFolder: (path: string) => Promise<boolean>;
  onDumpProgress: (callback: (progress: DumpProgress) => void) => () => void;

  // Database Import / Streaming Dump Loader
  selectImportFile: () => Promise<{ filePath: string; size: number; name: string } | null>;
  startImport: (options: ImportOptions) => Promise<IpcResponse<ImportResult>>;
  cancelImport: () => Promise<{ success: boolean }>;
  onImportProgress: (callback: (progress: ImportProgress) => void) => () => void;

  // Schema Diff & Comparison
  getDatabasesForConnection: (config: ConnectionConfig) => Promise<IpcResponse<string[]>>;
  compareSchemas: (req: SchemaCompareRequest) => Promise<IpcResponse<SchemaDiffResult>>;
  generateMigrationScript: (diff: SchemaDiffResult, options: MigrationScriptOptions) => Promise<IpcResponse<string>>;
  applyMigrationScript: (req: { targetConfig: ConnectionConfig; targetDatabase: string; script: string }) => Promise<IpcResponse<MigrationExecutionResult>>;
  onCompareProgress: (callback: (progress: CompareProgress) => void) => () => void;
  onMigrationProgress: (callback: (progress: MigrationProgress) => void) => () => void;

  // User & Privilege Management
  getUserServerInfo: () => Promise<IpcResponse<UserServerInfo>>;
  listUsers: () => Promise<IpcResponse<DbUserItem[]>>;
  getUserDetails: (user: string, host: string) => Promise<IpcResponse<DbUserDetails>>;
  generateUserSql: (plan: UserSavePlan) => Promise<IpcResponse<string[]>>;
  executeUserPlan: (statements: string[]) => Promise<IpcResponse<UserPlanExecutionResult>>;
  dropUser: (user: string, host: string, isRole?: boolean) => Promise<IpcResponse<boolean>>;
  revokeDatabasePrivileges: (user: string, host: string, database: string) => Promise<IpcResponse<boolean>>;
  revokeAllGlobalPrivileges: (user: string, host: string) => Promise<IpcResponse<boolean>>;

  // Processlist Viewer & Manager
  getProcessList: () => Promise<IpcResponse<ProcessListResponse>>;
  killProcess: (id: number, type?: 'CONNECTION' | 'QUERY') => Promise<IpcResponse<boolean>>;

  // Server Variables & Status Monitor
  getServerVariables: () => Promise<IpcResponse<ServerVariablesResponse>>;
  setServerVariable: (name: string, value: string) => Promise<IpcResponse<{ success: boolean; sql: string }>>;

  // App & Environment info
  getAppInfo?: () => Promise<AppInfo>;

  // HTTP Tunnel PHP Script
  getHttpTunnelPhpScript?: (accessKey?: string) => Promise<IpcResponse<string>>;
  saveHttpTunnelPhpFile?: (accessKey?: string) => Promise<{ success: boolean; filePath?: string; canceled?: boolean; error?: string }>;
}

export interface AppInfo {
  version: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  platform: string;
  arch: string;
}

export interface ServerVariableItem {
  name: string;
  value: string;
  category: string;
  isReadOnly?: boolean;
}

export interface ServerStatusItem {
  name: string;
  value: string;
  category: string;
  numericValue?: number;
}

export interface ServerOverviewMetrics {
  version: string;
  flavor: 'mariadb' | 'mysql';
  uptimeSeconds: number;
  uptimeFormatted: string;
  threadsConnected: number;
  threadsRunning: number;
  maxConnections: number;
  connectionUsagePct: number;
  queriesTotal: number;
  queriesPerSecond: number;
  slowQueries: number;
  bufferPoolSizeFormatted: string;
  bufferPoolHitRatio: number | null;
  bytesReceivedFormatted: string;
  bytesSentFormatted: string;
  openTables: number;
  tableLocksWaited: number;
}

export interface ServerVariablesResponse {
  variables: ServerVariableItem[];
  status: ServerStatusItem[];
  overview: ServerOverviewMetrics;
  serverTime: string;
}

export interface DbProcessItem {
  id: number;
  user: string;
  host: string;
  db: string | null;
  command: string;
  time: number;
  state: string | null;
  info: string | null;
  memoryUsed?: number;
  progress?: number;
  isCurrentConnection: boolean;
}

export interface ProcessListSummary {
  total: number;
  active: number;
  sleeping: number;
  locked: number;
  maxTime: number;
}

export interface ProcessListResponse {
  processes: DbProcessItem[];
  summary: ProcessListSummary;
  currentConnectionId: number;
  serverTime: string;
}

export type ServerFlavor = 'mariadb' | 'mysql';

export interface UserServerInfo {
  flavor: ServerFlavor;
  version: string;
  fullVersion: string;
  major: number;
  minor: number;
  patch: number;
  supportsRoles: boolean;
  supportsAccountLocking: boolean;
  supportsPasswordExpire: boolean;
  supportsPasswordHistory: boolean;
  supportsFailedLoginAttempts: boolean;
  supportsGlobalGrants: boolean;
  isMariaDb104Plus: boolean;
  availablePlugins: string[];
  defaultAuthPlugin: string;
}

export interface DbUserItem {
  user: string;
  host: string;
  isRole: boolean;
  plugin: string;
  hasPassword: boolean;
  accountLocked: boolean;
  passwordExpired: boolean;
  isCurrentUser: boolean;
}

export interface DatabasePrivilege {
  database: string;
  privileges: string[];
  grantOption: boolean;
}

export interface DbUserDetails {
  user: string;
  host: string;
  isRole: boolean;
  plugin: string;
  accountLocked: boolean;
  passwordExpired: boolean;
  passwordExpirePolicy?: 'DEFAULT' | 'NEVER' | 'INTERVAL';
  passwordExpireDays?: number;
  maxQueriesPerHour: number;
  maxUpdatesPerHour: number;
  maxConnectionsPerHour: number;
  maxUserConnections: number;
  sslType: 'NONE' | 'ANY' | 'X509' | 'SPECIFIED';
  globalPrivileges: string[];
  globalGrantOption: boolean;
  databasePrivileges: DatabasePrivilege[];
  assignedRoles: string[];
  defaultRole?: string;
  rawGrants: string[];
}

export interface UserSavePlan {
  isNew: boolean;
  user: string;
  host: string;
  originalUser?: string;
  originalHost?: string;
  isRole?: boolean;
  password?: string;
  authPlugin?: string;
  accountLocked?: boolean;
  passwordExpirePolicy?: 'DEFAULT' | 'NEVER' | 'IMMEDIATE' | 'INTERVAL';
  passwordExpireDays?: number;
  maxQueriesPerHour?: number;
  maxUpdatesPerHour?: number;
  maxConnectionsPerHour?: number;
  maxUserConnections?: number;
  sslType?: 'NONE' | 'ANY' | 'X509';
  globalPrivileges: string[];
  globalGrantOption: boolean;
  databasePrivileges: DatabasePrivilege[];
  assignedRoles?: string[];
  defaultRole?: string;
}

export interface UserPlanExecutionResult {
  success: boolean;
  statementsExecuted: number;
  statements: string[];
  errors: { statement: string; error: string }[];
  durationMs: number;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}

