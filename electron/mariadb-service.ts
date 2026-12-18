import mysql from 'mysql2/promise';
import { SshTunnelService, SshTunnelConfig, ActiveSshTunnel } from './ssh-tunnel-service';
import { HttpTunnelConnection, HttpTunnelConfig } from './http-tunnel-service';
import { createMysqlOldPasswordPlugin } from './mysql-old-password';

export interface MySqlConnectionOptions {
  id?: string;
  name?: string;
  host: string;
  port: number;
  user: string;
  password?: string;
  database?: string;
  charset?: string;
  ssl?: boolean | { rejectUnauthorized?: boolean };
  ssh?: SshTunnelConfig;
  httpTunnel?: HttpTunnelConfig;
  connectTimeout?: number;
}

export interface MySqlTableColumn {
  columnName: string;
  position: number;
  fieldType: string;
  isNullable: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
  isAutoIncrement: boolean;
  isUnique: boolean;
  comment?: string;
  collation?: string;
  extra?: string;
}

export interface MySqlTableIndex {
  name: string;
  unique: boolean;
  fields: string[];
  type: string;
}

export interface MySqlForeignKey {
  name: string;
  column: string;
  referencedTable: string;
  referencedColumn: string;
  updateRule?: string;
  deleteRule?: string;
}

export interface MySqlTableDetails {
  tableName: string;
  database: string;
  engine?: string;
  rows?: number;
  columns: MySqlTableColumn[];
  indices: MySqlTableIndex[];
  foreignKeys: MySqlForeignKey[];
  triggers: { name: string; event: string; timing: string }[];
  ddl: string;
}

export class MariaDbService {
  public activeConnection: mysql.Connection | null = null;
  private currentConfig: MySqlConnectionOptions | null = null;
  private activeTunnel: ActiveSshTunnel | null = null;
  private sshTunnelService: SshTunnelService = new SshTunnelService();
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private lastActivityTime: number = 0;
  private isBusy: boolean = false;
  private reconnectingPromise: Promise<mysql.Connection> | null = null;

  private static readonly KEEP_ALIVE_INTERVAL_MS = 10000;
  private static readonly IDLE_THRESHOLD_MS = 8000;

  public isConnected(): boolean {
    return this.currentConfig !== null && (this.activeConnection !== null || this.reconnectingPromise !== null);
  }

  public getCurrentConfig(): MySqlConnectionOptions | null {
    return this.currentConfig;
  }

  public getSshTunnelService(): SshTunnelService {
    return this.sshTunnelService;
  }

  public getActiveConnection(): mysql.Connection | null {
    return this.activeConnection;
  }

  public setBusy(busy: boolean): void {
    this.isBusy = busy;
  }

  private buildConnectionConfig(options: MySqlConnectionOptions, overrideHostPort?: { host: string; port: number }): mysql.ConnectionOptions {
    const config: mysql.ConnectionOptions = {
      host: overrideHostPort?.host || options.host || '127.0.0.1',
      port: overrideHostPort?.port || Number(options.port) || 3306,
      user: options.user || 'root',
      password: options.password || '',
      charset: options.charset || 'UTF8MB4',
      multipleStatements: true,
      decimalNumbers: true,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      connectTimeout: options.connectTimeout || 10000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000
    };

    if (options.database && options.database.trim()) {
      config.database = options.database.trim();
    }

    if (options.ssl) {
      config.ssl = typeof options.ssl === 'object' ? options.ssl : { rejectUnauthorized: false };
    }

    const oldPasswordPlugin = createMysqlOldPasswordPlugin();
    (config as any).authPlugins = {
      mysql_old_password: oldPasswordPlugin,
      '': oldPasswordPlugin
    };

    return config;
  }

  private async createConnectionInstance(
    options: MySqlConnectionOptions,
    overrideHostPort?: { host: string; port: number }
  ): Promise<mysql.Connection> {
    if (options.httpTunnel && options.httpTunnel.enabled) {
      const httpConn = new HttpTunnelConnection(options.httpTunnel, {
        host: options.host || '127.0.0.1',
        port: Number(options.port) || 3306,
        user: options.user || 'root',
        password: options.password || '',
        database: options.database,
        charset: options.charset || 'utf8mb4',
        connectTimeout: options.connectTimeout || 15000
      });
      // Verify connectivity immediately
      await httpConn.ping();
      return httpConn as unknown as mysql.Connection;
    }

    const connConfig = this.buildConnectionConfig(options, overrideHostPort);
    return await mysql.createConnection(connConfig);
  }

  public async testConnection(options: MySqlConnectionOptions): Promise<{
    success: boolean;
    message: string;
    pingMs: number;
    serverVersion?: string;
  }> {
    const start = Date.now();
    let conn: mysql.Connection | null = null;
    let tempTunnel: ActiveSshTunnel | null = null;

    try {
      // Si tiene Puente HTTP habilitado, probar a través del script PHP
      if (options.httpTunnel && options.httpTunnel.enabled) {
        const httpConn = new HttpTunnelConnection(options.httpTunnel, {
          host: options.host || '127.0.0.1',
          port: Number(options.port) || 3306,
          user: options.user || 'root',
          password: options.password || '',
          database: options.database,
          charset: options.charset || 'utf8mb4',
          connectTimeout: options.connectTimeout || 15000
        });
        const pingInfo = await httpConn.ping();
        const pingMs = Date.now() - start;
        const ver = pingInfo.serverVersion || '';
        const phpSuffix = pingInfo.phpVersion ? ` (vía Puente HTTP PHP ${pingInfo.phpVersion} 🌐)` : ' (vía Puente HTTP 🌐)';
        return {
          success: true,
          message: `¡Conexión exitosa a ${ver ? `MariaDB/MySQL v${ver}` : 'la base de datos'}${phpSuffix}!`,
          pingMs,
          serverVersion: ver
        };
      }

      let hostPortOverride: { host: string; port: number } | undefined;

      // Si tiene túnel SSH habilitado, inicializar túnel temporal para el test
      if (options.ssh && options.ssh.enabled) {
        try {
          tempTunnel = await this.sshTunnelService.createTunnel(
            options.ssh,
            options.host || '127.0.0.1',
            options.port || 3306
          );
          hostPortOverride = {
            host: tempTunnel.localHost,
            port: tempTunnel.localPort
          };
        } catch (sshErr: any) {
          return {
            success: false,
            message: `Error al abrir túnel SSH: ${sshErr.message}`,
            pingMs: Date.now() - start
          };
        }
      }

      const connConfig = this.buildConnectionConfig(options, hostPortOverride);
      conn = await mysql.createConnection(connConfig);
      
      const [rows] = await conn.query('SELECT VERSION() AS version, CURRENT_USER() AS user');
      const pingMs = Date.now() - start;
      const version = Array.isArray(rows) && (rows[0] as any)?.version ? String((rows[0] as any).version) : '';
      
      await conn.end();
      conn = null;

      const sshSuffix = options.ssh?.enabled ? ' (vía túnel SSH 🔐)' : '';

      return {
        success: true,
        message: `¡Conexión exitosa a ${version ? `MariaDB/MySQL v${version}` : 'la base de datos'}${sshSuffix}!`,
        pingMs,
        serverVersion: version
      };
    } catch (err: any) {
      const pingMs = Date.now() - start;
      if (conn) {
        try { await conn.end(); } catch {}
      }
      return {
        success: false,
        message: err.message || String(err),
        pingMs
      };
    } finally {
      if (tempTunnel) {
        try {
          await tempTunnel.close();
        } catch (closeErr) {
          console.warn('Error closing temporary SSH tunnel after test:', closeErr);
        }
      }
    }
  }

  public async connect(options: MySqlConnectionOptions): Promise<void> {
    if (this.activeConnection || this.activeTunnel) {
      await this.disconnect();
    }

    let hostPortOverride: { host: string; port: number } | undefined;

    // Si tiene túnel SSH habilitado (y no es puente HTTP), crear túnel persistente para la sesión
    if (!options.httpTunnel?.enabled && options.ssh && options.ssh.enabled) {
      try {
        this.activeTunnel = await this.sshTunnelService.createTunnel(
          options.ssh,
          options.host || '127.0.0.1',
          options.port || 3306
        );
        hostPortOverride = {
          host: this.activeTunnel.localHost,
          port: this.activeTunnel.localPort
        };
      } catch (sshErr: any) {
        throw new Error(`Fallo al establecer túnel SSH: ${sshErr.message}`);
      }
    }

    try {
      const conn = await this.createConnectionInstance(options, hostPortOverride);

      // Keep connection alive with error listener
      conn.on('error', (err) => {
        console.error('MySQL connection error:', err);
        if (err.code === 'PROTOCOL_CONNECTION_LOST' || (err as any).code === 'ECONNRESET') {
          this.activeConnection = null;
        }
      });

      this.activeConnection = conn;
      this.currentConfig = { ...options };
      this.lastActivityTime = Date.now();
      this.startKeepAlive();

      // If database wasn't specified, pick the first non-system DB if available
      if (!this.currentConfig.database) {
        try {
          const dbs = await this.getDatabases();
          const nonSystem = dbs.find(d => !['information_schema', 'mysql', 'performance_schema', 'sys'].includes(d.toLowerCase()));
          if (nonSystem) {
            await this.switchDatabase(nonSystem);
          }
        } catch {
          // Ignore if error listing DBs initially
        }
      }
    } catch (mysqlErr: any) {
      // Si falló la conexión mysql, cerrar el túnel SSH activo
      if (this.activeTunnel) {
        try {
          await this.activeTunnel.close();
        } catch {}
        this.activeTunnel = null;
      }
      throw mysqlErr;
    }
  }

  public async disconnect(): Promise<void> {
    this.stopKeepAlive();
    try {
      if (this.activeConnection) {
        await this.activeConnection.end();
      }
    } catch (err) {
      console.warn('Error closing connection:', err);
    } finally {
      this.activeConnection = null;
      this.currentConfig = null;
      if (this.activeTunnel) {
        try {
          await this.activeTunnel.close();
        } catch (tunnelErr) {
          console.warn('Error closing SSH tunnel during disconnect:', tunnelErr);
        }
        this.activeTunnel = null;
      }
    }
  }

  public isConnectionClosedError(err: any): boolean {
    if (!err) return false;
    const msg = String(err.message || err).toLowerCase();
    const code = String(err.code || '').toUpperCase();

    return (
      msg.includes('closed state') ||
      msg.includes('connection is in closed') ||
      msg.includes('connection is closed') ||
      msg.includes('connection lost') ||
      msg.includes('server closed the connection') ||
      msg.includes('stream has been ended') ||
      msg.includes('socket has been ended') ||
      msg.includes('this socket is closed') ||
      msg.includes('client has encountered a connection error') ||
      code === 'PROTOCOL_CONNECTION_LOST' ||
      code === 'ECONNRESET' ||
      code === 'EPIPE' ||
      code === 'ETIMEDOUT' ||
      code === 'ECONNREFUSED' ||
      code === 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR' ||
      code === 'ER_SERVER_SHUTDOWN' ||
      Boolean((err as any).fatal)
    );
  }

  public isSocketDead(conn: mysql.Connection | null): boolean {
    if (!conn) return true;
    if ((conn as any).isHttpTunnel) {
      return Boolean((conn as any)._closing);
    }
    const rawConn = (conn as any).connection;
    if (!rawConn) return true;
    if (rawConn._closing) return true;
    const stream = rawConn.stream;
    if (!stream) return true;
    if (stream.destroyed || !stream.writable) return true;
    if (this.activeTunnel && this.activeTunnel.isAlive && !this.activeTunnel.isAlive()) {
      return true;
    }
    return false;
  }

  public async reconnect(): Promise<mysql.Connection> {
    if (this.reconnectingPromise) {
      return this.reconnectingPromise;
    }

    this.reconnectingPromise = (async () => {
      if (!this.currentConfig) {
        throw new Error('No hay una sesión activa para reconectar.');
      }

      console.log('[MariaDbService] 🔄 Reconectando sesión MariaDB / MySQL automáticamente...');

      // Limpiar conexión anterior
      if (this.activeConnection) {
        try {
          await this.activeConnection.end();
        } catch {}
        this.activeConnection = null;
      }

      // Si tiene túnel SSH (y no es puente HTTP), verificar si sigue vivo o recrearlo
      let hostPortOverride: { host: string; port: number } | undefined;
      if (!this.currentConfig.httpTunnel?.enabled && this.currentConfig.ssh && this.currentConfig.ssh.enabled) {
        const tunnelDead = !this.activeTunnel || (this.activeTunnel.isAlive && !this.activeTunnel.isAlive());
        if (tunnelDead) {
          console.log('[MariaDbService] 🔄 Reestableciendo túnel SSH caído...');
          if (this.activeTunnel) {
            try { await this.activeTunnel.close(); } catch {}
            this.activeTunnel = null;
          }
          this.activeTunnel = await this.sshTunnelService.createTunnel(
            this.currentConfig.ssh,
            this.currentConfig.host || '127.0.0.1',
            this.currentConfig.port || 3306
          );
        }

        if (this.activeTunnel) {
          hostPortOverride = {
            host: this.activeTunnel.localHost,
            port: this.activeTunnel.localPort
          };
        }
      }

      const conn = await this.createConnectionInstance(this.currentConfig, hostPortOverride);

      conn.on('error', (err) => {
        console.error('MySQL connection error:', err);
        if (err.code === 'PROTOCOL_CONNECTION_LOST' || (err as any).code === 'ECONNRESET') {
          this.activeConnection = null;
        }
      });

      this.activeConnection = conn;
      this.lastActivityTime = Date.now();

      // Restaurar base de datos seleccionada si existía
      if (this.currentConfig.database) {
        try {
          const cleanDb = this.currentConfig.database.replace(/`/g, '');
          await conn.query(`USE \`${cleanDb}\`;`);
        } catch (dbErr) {
          console.warn('[MariaDbService] Advertencia al restaurar base de datos tras reconexión:', dbErr);
        }
      }

      console.log('[MariaDbService] ✅ Reconexión automática a MariaDB/MySQL exitosa.');
      return conn;
    })().finally(() => {
      this.reconnectingPromise = null;
    });

    return this.reconnectingPromise;
  }

  public async ensureConnection(): Promise<mysql.Connection> {
    if (!this.currentConfig) {
      throw new Error('No hay conexión activa a la base de datos MariaDB / MySQL.');
    }

    if (this.activeConnection && !this.isSocketDead(this.activeConnection)) {
      return this.activeConnection;
    }

    return await this.reconnect();
  }

  private startKeepAlive(): void {
    this.stopKeepAlive();
    this.lastActivityTime = Date.now();
    this.keepAliveTimer = setInterval(async () => {
      await this.keepAliveTick();
    }, MariaDbService.KEEP_ALIVE_INTERVAL_MS);

    if (this.keepAliveTimer?.unref) {
      this.keepAliveTimer.unref();
    }
  }

  private stopKeepAlive(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  private async keepAliveTick(): Promise<void> {
    if (!this.activeConnection || !this.currentConfig || this.isBusy || this.reconnectingPromise) {
      return;
    }

    const now = Date.now();
    if (now - this.lastActivityTime < MariaDbService.IDLE_THRESHOLD_MS) {
      return;
    }

    try {
      if (this.isSocketDead(this.activeConnection)) {
        console.warn('[Keep-Alive] Socket cerrado detectado en tick de inactividad. Reconectando...');
        await this.reconnect();
        return;
      }

      await this.activeConnection.ping();
      this.lastActivityTime = Date.now();
    } catch (pingErr: any) {
      console.warn('[Keep-Alive] Ping falló:', pingErr?.message || pingErr);
      if (this.isConnectionClosedError(pingErr)) {
        this.activeConnection = null;
        try {
          await this.reconnect();
        } catch (recErr: any) {
          console.warn('[Keep-Alive] Reconexión automática tras fallo de ping no tuvo éxito:', recErr?.message || recErr);
        }
      }
    }
  }

  public async executeWithAutoReconnect<T>(action: (conn: mysql.Connection) => Promise<T>): Promise<T> {
    this.isBusy = true;
    try {
      const conn = await this.ensureConnection();
      this.lastActivityTime = Date.now();
      try {
        const result = await action(conn);
        this.lastActivityTime = Date.now();
        return result;
      } catch (err: any) {
        if (this.isConnectionClosedError(err)) {
          console.warn('[MariaDbService] Conexión cerrada detectada durante ejecución. Reconectando y reintentando automáticamente...', err.message || err);
          const newConn = await this.reconnect();
          this.lastActivityTime = Date.now();
          const result = await action(newConn);
          this.lastActivityTime = Date.now();
          return result;
        }
        throw err;
      }
    } finally {
      this.isBusy = false;
    }
  }

  public async query<T = any>(sql: string, values?: any[]): Promise<[T, any]> {
    return this.executeWithAutoReconnect(async (conn) => {
      return (await conn.query(sql, values)) as [T, any];
    });
  }

  public async switchDatabase(databaseName: string): Promise<void> {
    const cleanDb = databaseName.replace(/`/g, '');
    await this.query(`USE \`${cleanDb}\`;`);
    if (this.currentConfig) {
      this.currentConfig.database = cleanDb;
    }
  }

  public async getDatabases(): Promise<string[]> {
    const [rows] = await this.query('SHOW DATABASES;');
    if (!Array.isArray(rows)) return [];
    return rows.map((r: any) => Object.values(r)[0] as string).filter(Boolean);
  }

  public async createDatabase(options: { name: string; charset?: string; collation?: string }): Promise<{ database: string }> {
    const cleanName = options.name.trim().replace(/`/g, '');
    if (!cleanName) {
      throw new Error('El nombre de la base de datos no puede estar vacío.');
    }
    const charset = options.charset || 'utf8mb4';
    const collation = options.collation || (charset === 'utf8mb4' ? 'utf8mb4_unicode_ci' : `${charset}_general_ci`);

    const sql = `CREATE DATABASE \`${cleanName}\` CHARACTER SET ${charset} COLLATE ${collation};`;
    await this.query(sql);
    await this.switchDatabase(cleanName);
    return { database: cleanName };
  }

  public async dropDatabase(name: string): Promise<void> {
    const cleanName = name.trim().replace(/`/g, '');
    await this.query(`DROP DATABASE \`${cleanName}\`;`);
    if (this.currentConfig?.database === cleanName) {
      this.currentConfig.database = undefined;
    }
  }

  private formatValue(val: any): any {
    if (val === null || val === undefined) return null;
    if (Buffer.isBuffer(val)) {
      try {
        const text = val.toString('utf-8');
        // If printable ASCII/Unicode, return as text, otherwise binary representation
        if (/^[\x20-\x7E\s\u00A0-\uFFFF]*$/.test(text.substring(0, 100))) {
          return text;
        }
        return `[BLOB Binary ${val.length} bytes]`;
      } catch {
        return `[BLOB Binary ${val.length} bytes]`;
      }
    }
    if (typeof val === 'object' && !(val instanceof Date)) {
      try {
        return JSON.stringify(val);
      } catch {
        return String(val);
      }
    }
    if (val instanceof Date) {
      return val.toISOString();
    }
    if (typeof val === 'bigint') {
      return val.toString();
    }
    return val;
  }

  public async executeQuery(sql: string, maxRows: number = 1000): Promise<{
    columns: string[];
    fieldsMeta?: {
      name: string;
      orgName: string;
      table: string;
      orgTable: string;
      db: string;
      type?: number;
      flags?: number;
      isPrimary?: boolean;
    }[];
    rows: Record<string, any>[];
    rowCount: number;
    affectedRows?: number;
    insertId?: number | string;
    executionTimeMs: number;
    sql: string;
    hasMore?: boolean;
    messages?: string[];
  }> {
    const trimmed = sql.trim();
    if (!trimmed) {
      throw new Error('La consulta está vacía.');
    }

    // Check if switching database via query (e.g. USE db;)
    const useMatch = trimmed.match(/^USE\s+[`"']?([a-zA-Z0-9_$]+)[`"']?\s*;?$/i);
    if (useMatch) {
      const db = useMatch[1];
      await this.switchDatabase(db);
      return {
        columns: ['RESULTADO'],
        rows: [{ RESULTADO: `Base de datos cambiada a '${db}'` }],
        rowCount: 1,
        affectedRows: 0,
        executionTimeMs: 0,
        sql: trimmed
      };
    }

    return this.executeWithAutoReconnect(async (conn) => {
      const startTime = Date.now();
      try {
        // Check if script contains client-side DELIMITER commands
        if (/^\s*DELIMITER\b/im.test(trimmed)) {
          const statements = this.splitSqlStatements(trimmed);
          if (statements.length === 0) {
            throw new Error('No se encontraron sentencias válidas para ejecutar.');
          }
          let totalAffected = 0;
          let lastResult: any = null;
          let lastFields: any = null;
          for (const stmt of statements) {
            const [res, fields] = await conn.query(stmt);
            lastResult = res;
            lastFields = fields;
            if (res && typeof (res as any).affectedRows === 'number') {
              totalAffected += (res as any).affectedRows;
            }
          }
          const executionTimeMs = Date.now() - startTime;

          if (Array.isArray(lastResult)) {
            const rows = lastResult as any[];
            const hasMore = rows.length > maxRows;
            const slicedRows = hasMore ? rows.slice(0, maxRows) : rows;
            const columns = lastFields && Array.isArray(lastFields)
              ? (lastFields as any[]).map((f: any) => f.name)
              : (slicedRows[0] ? Object.keys(slicedRows[0]) : []);
            const fieldsMeta = lastFields && Array.isArray(lastFields)
              ? (lastFields as any[]).map((f: any) => ({
                  name: f.name || '',
                  orgName: f.orgName || f.name || '',
                  table: f.table || '',
                  orgTable: f.orgTable || f.table || '',
                  db: f.db || f.schema || this.currentConfig?.database || '',
                  type: f.columnType ?? f.type,
                  flags: typeof f.flags === 'number' ? f.flags : undefined,
                  isPrimary: typeof f.flags === 'number' ? (f.flags & 2) !== 0 : false
                }))
              : undefined;
            const formattedRows = slicedRows.map((row: any) => {
              const item: any = {};
              for (const key of Object.keys(row)) {
                item[key] = this.formatValue(row[key]);
              }
              return item;
            });
            return {
              columns,
              fieldsMeta,
              rows: formattedRows,
              rowCount: formattedRows.length,
              executionTimeMs,
              sql: trimmed,
              hasMore
            };
          }

          return {
            columns: ['RESULTADO'],
            rows: [{ RESULTADO: `Ejecutadas con éxito ${statements.length} sentencias.` }],
            rowCount: 1,
            affectedRows: totalAffected,
            executionTimeMs,
            sql: trimmed
          };
        }

        const [rawResult, fields] = await conn.query(trimmed);
        const executionTimeMs = Date.now() - startTime;

        // When multiple statements run, rawResult is an array of resultsets
        let mainResult: any = rawResult;
        let fieldDefs: any = fields;
        if (Array.isArray(rawResult) && rawResult.length > 0 && Array.isArray(rawResult[0])) {
          // Pick the last SELECT resultset or the first result
          let selectIndex = -1;
          const arr = rawResult as any[];
          for (let i = arr.length - 1; i >= 0; i--) {
            if (Array.isArray(arr[i])) {
              selectIndex = i;
              break;
            }
          }
          if (selectIndex >= 0) {
            mainResult = arr[selectIndex];
            if (Array.isArray(fields) && fields[selectIndex]) {
              fieldDefs = (fields as any[])[selectIndex];
            }
          }
        }

        // If it's an array of rows (SELECT / SHOW / DESCRIBE / EXPLAIN)
        if (Array.isArray(mainResult)) {
          const rows = mainResult as any[];
          const hasMore = rows.length > maxRows;
          const slicedRows = hasMore ? rows.slice(0, maxRows) : rows;

          let columns: string[] = [];
          let fieldsMeta: Array<{
            name: string;
            orgName: string;
            table: string;
            orgTable: string;
            db: string;
            type?: number;
            flags?: number;
            isPrimary?: boolean;
          }> | undefined = undefined;

          if (Array.isArray(fieldDefs) && fieldDefs.length > 0) {
            columns = (fieldDefs as any[]).map(f => f.name || String(f));
            fieldsMeta = (fieldDefs as any[]).map(f => ({
              name: f.name || '',
              orgName: f.orgName || f.name || '',
              table: f.table || '',
              orgTable: f.orgTable || f.table || '',
              db: f.db || f.schema || this.currentConfig?.database || '',
              type: f.columnType ?? f.type,
              flags: typeof f.flags === 'number' ? f.flags : undefined,
              isPrimary: typeof f.flags === 'number' ? (f.flags & 2) !== 0 : false
            }));
          } else if (slicedRows.length > 0) {
            columns = Object.keys(slicedRows[0]);
          }

          const formattedRows = slicedRows.map(row => {
            const item: Record<string, any> = {};
            for (const key of Object.keys(row)) {
              item[key] = this.formatValue(row[key]);
            }
            return item;
          });

          return {
            columns,
            fieldsMeta,
            rows: formattedRows,
            rowCount: formattedRows.length,
            executionTimeMs,
            sql: trimmed,
            hasMore
          };
        }

        // If it's an OkPacket / ResultSetHeader (INSERT / UPDATE / DELETE / DDL)
        const header = mainResult as any;
        const affectedRows = typeof header?.affectedRows === 'number' ? header.affectedRows : 0;
        const insertId = header?.insertId;
        const message = header?.message || `Operación completada con éxito. Filas afectadas: ${affectedRows}${insertId ? ` (ID generado: ${insertId})` : ''}`;

        return {
          columns: ['RESULTADO'],
          rows: [{ RESULTADO: message }],
          rowCount: 1,
          affectedRows,
          insertId: insertId || undefined,
          executionTimeMs,
          sql: trimmed
        };
      } catch (err: any) {
        throw err;
      }
    });
  }

  private parseSqlTemporalExpression(val: any): string | null {
    if (val && typeof val === 'object' && typeof val.__sqlExpr === 'string') {
      val = val.__sqlExpr;
    }
    if (typeof val !== 'string') return null;
    const trimmed = val.trim().toUpperCase();
    const allowed: Record<string, string> = {
      'NOW()': 'NOW()',
      'NOW': 'NOW()',
      'CURRENT_TIMESTAMP': 'CURRENT_TIMESTAMP',
      'CURRENT_TIMESTAMP()': 'CURRENT_TIMESTAMP()',
      'CURRENT_DATE': 'CURRENT_DATE',
      'CURRENT_DATE()': 'CURRENT_DATE()',
      'CURDATE()': 'CURDATE()',
      'CURDATE': 'CURDATE()',
      'CURRENT_TIME': 'CURRENT_TIME',
      'CURRENT_TIME()': 'CURRENT_TIME()',
      'CURTIME()': 'CURTIME()',
      'CURTIME': 'CURTIME()',
      'SYSDATE()': 'SYSDATE()',
      'UTC_TIMESTAMP': 'UTC_TIMESTAMP()',
      'UTC_TIMESTAMP()': 'UTC_TIMESTAMP()',
      'UTC_DATE': 'UTC_DATE()',
      'UTC_DATE()': 'UTC_DATE()',
      'UTC_TIME': 'UTC_TIME()',
      'UTC_TIME()': 'UTC_TIME()'
    };
    return allowed[trimmed] || null;
  }

  public async updateCell(params: {
    db?: string;
    table: string;
    column: string;
    newValue: any;
    oldRow: Record<string, any>;
    fieldsMeta?: {
      name: string;
      orgName: string;
      table: string;
      orgTable: string;
      db: string;
      isPrimary?: boolean;
    }[];
  }): Promise<{
    affectedRows: number;
    changedRows?: number;
    sql: string;
    primaryKeysUsed: string[];
    usedStrategy: 'primary_key' | 'full_row_match';
    resolvedValue?: any;
  }> {
    return this.executeWithAutoReconnect(async (conn) => {
      const cleanTable = (params.table || '').replace(/[`'"]/g, '').trim();
      const cleanColumn = (params.column || '').replace(/[`'"]/g, '').trim();
      const targetDb = (params.db || this.currentConfig?.database || '').replace(/[`'"]/g, '').trim();

      if (!cleanTable) {
        throw new Error('No se pudo identificar la tabla de origen para este campo.');
      }
      if (!cleanColumn) {
        throw new Error('No se especificó la columna a modificar.');
      }

      const escapeId = (id: string) => '`' + id.replace(/`/g, '``') + '`';
      const tableRef = targetDb ? `${escapeId(targetDb)}.${escapeId(cleanTable)}` : escapeId(cleanTable);

      // Helper to find old column value in oldRow (accounting for aliases via fieldsMeta)
      const findOldValue = (colOrgName: string): { found: boolean; value: any } => {
        if (params.fieldsMeta && params.fieldsMeta.length > 0) {
          const match = params.fieldsMeta.find(f =>
            (f.orgTable === cleanTable || !f.orgTable) &&
            (f.orgName === colOrgName || f.name === colOrgName)
          );
          if (match && match.name in params.oldRow) {
            return { found: true, value: params.oldRow[match.name] };
          }
        }
        if (colOrgName in params.oldRow) {
          return { found: true, value: params.oldRow[colOrgName] };
        }
        return { found: false, value: undefined };
      };

      // 1. Check Primary Key of table
      let primaryKeys: string[] = [];
      try {
        const [pkRows] = await conn.query(`SHOW KEYS FROM ${tableRef} WHERE Key_name = 'PRIMARY';`);
        if (Array.isArray(pkRows)) {
          for (const r of pkRows) {
            const pkCol = (r as any).Column_name || (r as any).column_name || (r as any).COLUMN_NAME;
            if (pkCol && typeof pkCol === 'string') {
              primaryKeys.push(pkCol);
            }
          }
        }
      } catch (err) {
        // Fallback to fieldsMeta if SHOW KEYS fails
        if (params.fieldsMeta) {
          primaryKeys = params.fieldsMeta
            .filter(f => (f.orgTable === cleanTable || !f.orgTable) && f.isPrimary)
            .map(f => f.orgName || f.name);
        }
      }

      // Check if all primary keys are present in oldRow
      const pkMatches: { col: string; value: any }[] = [];
      let canUsePrimaryKey = primaryKeys.length > 0;
      if (canUsePrimaryKey) {
        for (const pk of primaryKeys) {
          const res = findOldValue(pk);
          if (!res.found || res.value === undefined) {
            canUsePrimaryKey = false;
            break;
          }
          pkMatches.push({ col: pk, value: res.value });
        }
      }

      const sqlExpr = this.parseSqlTemporalExpression(params.newValue);
      const valToSet = params.newValue === undefined ? null : params.newValue;

      // STRATEGY 1: Primary Key Match
      if (canUsePrimaryKey && pkMatches.length > 0) {
        const whereClauses: string[] = [];
        const whereParams: any[] = [];
        for (const pk of pkMatches) {
          if (pk.value === null) {
            whereClauses.push(`${escapeId(pk.col)} IS NULL`);
          } else {
            whereClauses.push(`${escapeId(pk.col)} = ?`);
            whereParams.push(pk.value);
          }
        }
        const whereSql = whereClauses.join(' AND ');

        // Safety verification: Check that row actually exists
        const [countRows] = await conn.query(
          `SELECT COUNT(*) AS total_matches FROM ${tableRef} WHERE ${whereSql};`,
          whereParams
        );
        const count = Number((countRows as any[])[0]?.total_matches || 0);
        if (count === 0) {
          throw new Error('La fila original no fue encontrada en la base de datos (posiblemente fue eliminada o su clave primaria cambió).');
        }

        // Execute UPDATE
        const setSql = sqlExpr ? `${escapeId(cleanColumn)} = ${sqlExpr}` : `${escapeId(cleanColumn)} = ?`;
        const updateSql = `UPDATE ${tableRef} SET ${setSql} WHERE ${whereSql} LIMIT 1;`;
        const updateParams = sqlExpr ? [...whereParams] : [valToSet, ...whereParams];
        const [updateRes] = await conn.query(updateSql, updateParams);

        const affected = (updateRes as any)?.affectedRows ?? 1;
        const changed = (updateRes as any)?.changedRows;

        let resolvedValue: any = sqlExpr ? sqlExpr : valToSet;
        if (sqlExpr) {
          try {
            const [valRows] = await conn.query(
              `SELECT ${escapeId(cleanColumn)} AS updated_val FROM ${tableRef} WHERE ${whereSql} LIMIT 1;`,
              whereParams
            );
            if (Array.isArray(valRows) && valRows.length > 0 && 'updated_val' in (valRows[0] as any)) {
              resolvedValue = this.formatValue((valRows[0] as any).updated_val);
            }
          } catch {
            // Keep sqlExpr if select fails
          }
        }

        return {
          affectedRows: affected,
          changedRows: changed,
          sql: updateSql,
          primaryKeysUsed: primaryKeys,
          usedStrategy: 'primary_key',
          resolvedValue
        };
      }

      // STRATEGY 2: Full Row Match (when no PK or PK not in SELECT)
      const matchColumns: { col: string; value: any }[] = [];
      if (params.fieldsMeta && params.fieldsMeta.length > 0) {
        for (const f of params.fieldsMeta) {
          if ((!f.orgTable || f.orgTable === cleanTable) && f.name in params.oldRow) {
            const colOrg = f.orgName || f.name;
            if (!matchColumns.some(m => m.col === colOrg)) {
              matchColumns.push({ col: colOrg, value: params.oldRow[f.name] });
            }
          }
        }
      } else {
        for (const [key, val] of Object.entries(params.oldRow)) {
          matchColumns.push({ col: key, value: val });
        }
      }

      if (matchColumns.length === 0) {
        throw new Error('No hay columnas suficientes en la fila para identificar el registro a modificar de forma segura.');
      }

      const whereClauses: string[] = [];
      const whereParams: any[] = [];
      for (const col of matchColumns) {
        if (col.value === null || col.value === undefined) {
          whereClauses.push(`${escapeId(col.col)} IS NULL`);
        } else {
          whereClauses.push(`${escapeId(col.col)} = ?`);
          whereParams.push(col.value);
        }
      }
      const whereSql = whereClauses.join(' AND ');

      // CRUCIAL SAFETY CHECK: Ensure exactly 1 row matches!
      const [countRows] = await conn.query(
        `SELECT COUNT(*) AS total_matches FROM ${tableRef} WHERE ${whereSql};`,
        whereParams
      );
      const totalMatches = Number((countRows as any[])[0]?.total_matches || 0);

      if (totalMatches === 0) {
        throw new Error('No se encontró ninguna fila que coincida con los valores originales en la tabla. Es posible que los datos hayan sido modificados previamente.');
      }

      if (totalMatches > 1) {
        throw new Error(
          `Modificación bloqueada por seguridad: Se encontraron ${totalMatches} filas idénticas con estos mismos valores porque la consulta no incluye la Clave Primaria (Primary Key). Para evitar modificar otras filas por accidente, incluye la clave primaria en la consulta SQL (ej: SELECT id, ...).`
        );
      }

      // Exactly 1 row verified unique: safe to update!
      const setSql = sqlExpr ? `${escapeId(cleanColumn)} = ${sqlExpr}` : `${escapeId(cleanColumn)} = ?`;
      const updateSql = `UPDATE ${tableRef} SET ${setSql} WHERE ${whereSql} LIMIT 1;`;
      const updateParams = sqlExpr ? [...whereParams] : [valToSet, ...whereParams];
      const [updateRes] = await conn.query(updateSql, updateParams);

      const affected = (updateRes as any)?.affectedRows ?? 1;
      const changed = (updateRes as any)?.changedRows;

      let resolvedValue: any = sqlExpr ? sqlExpr : valToSet;
      if (sqlExpr) {
        try {
          const [exprRows] = await conn.query(`SELECT ${sqlExpr} AS expr_val;`);
          if (Array.isArray(exprRows) && exprRows.length > 0 && 'expr_val' in (exprRows[0] as any)) {
            resolvedValue = this.formatValue((exprRows[0] as any).expr_val);
          }
        } catch {
          // Keep sqlExpr
        }
      }

      return {
        affectedRows: affected,
        changedRows: changed,
        sql: updateSql,
        primaryKeysUsed: [],
        usedStrategy: 'full_row_match',
        resolvedValue
      };
    });
  }

  public async deleteRow(params: {
    db?: string;
    table: string;
    row: Record<string, any>;
    fieldsMeta?: {
      name: string;
      orgName: string;
      table: string;
      orgTable: string;
      db: string;
      isPrimary?: boolean;
    }[];
  }): Promise<{
    affectedRows: number;
    sql: string;
    primaryKeysUsed: string[];
    usedStrategy: 'primary_key' | 'full_row_match';
  }> {
    return this.executeWithAutoReconnect(async (conn) => {
      const cleanTable = (params.table || '').replace(/[`'"]/g, '').trim();
      const targetDb = (params.db || this.currentConfig?.database || '').replace(/[`'"]/g, '').trim();

      if (!cleanTable) {
        throw new Error('No se pudo identificar la tabla de origen para eliminar la fila.');
      }

      const escapeId = (id: string) => '`' + id.replace(/`/g, '``') + '`';
      const tableRef = targetDb ? `${escapeId(targetDb)}.${escapeId(cleanTable)}` : escapeId(cleanTable);

      const findOldValue = (colOrgName: string): { found: boolean; value: any } => {
        if (params.fieldsMeta && params.fieldsMeta.length > 0) {
          const match = params.fieldsMeta.find(f =>
            (f.orgTable === cleanTable || !f.orgTable) &&
            (f.orgName === colOrgName || f.name === colOrgName)
          );
          if (match && match.name in params.row) {
            return { found: true, value: params.row[match.name] };
          }
        }
        if (colOrgName in params.row) {
          return { found: true, value: params.row[colOrgName] };
        }
        return { found: false, value: undefined };
      };

      // 1. Check Primary Key of table
      let primaryKeys: string[] = [];
      try {
        const [pkRows] = await conn.query(`SHOW KEYS FROM ${tableRef} WHERE Key_name = 'PRIMARY';`);
        if (Array.isArray(pkRows)) {
          for (const r of pkRows) {
            const pkCol = (r as any).Column_name || (r as any).column_name || (r as any).COLUMN_NAME;
            if (pkCol && typeof pkCol === 'string') {
              primaryKeys.push(pkCol);
            }
          }
        }
      } catch (err) {
        if (params.fieldsMeta) {
          primaryKeys = params.fieldsMeta
            .filter(f => (f.orgTable === cleanTable || !f.orgTable) && f.isPrimary)
            .map(f => f.orgName || f.name);
        }
      }

      const pkMatches: { col: string; value: any }[] = [];
      let canUsePrimaryKey = primaryKeys.length > 0;
      if (canUsePrimaryKey) {
        for (const pk of primaryKeys) {
          const res = findOldValue(pk);
          if (!res.found || res.value === undefined) {
            canUsePrimaryKey = false;
            break;
          }
          pkMatches.push({ col: pk, value: res.value });
        }
      }

      // STRATEGY 1: Primary Key Match
      if (canUsePrimaryKey && pkMatches.length > 0) {
        const whereClauses: string[] = [];
        const whereParams: any[] = [];
        for (const pk of pkMatches) {
          if (pk.value === null) {
            whereClauses.push(`${escapeId(pk.col)} IS NULL`);
          } else {
            whereClauses.push(`${escapeId(pk.col)} = ?`);
            whereParams.push(pk.value);
          }
        }
        const whereSql = whereClauses.join(' AND ');

        // Safety verification: Check that row actually exists
        const [countRows] = await conn.query(
          `SELECT COUNT(*) AS total_matches FROM ${tableRef} WHERE ${whereSql};`,
          whereParams
        );
        const count = Number((countRows as any[])[0]?.total_matches || 0);
        if (count === 0) {
          throw new Error('La fila original no fue encontrada en la base de datos (posiblemente ya fue eliminada o su clave primaria cambió).');
        }

        const deleteSql = `DELETE FROM ${tableRef} WHERE ${whereSql} LIMIT 1;`;
        const [deleteRes] = await conn.query(deleteSql, whereParams);
        const affected = (deleteRes as any)?.affectedRows ?? 1;

        return {
          affectedRows: affected,
          sql: deleteSql,
          primaryKeysUsed: primaryKeys,
          usedStrategy: 'primary_key'
        };
      }

      // STRATEGY 2: Full Row Match
      const matchColumns: { col: string; value: any }[] = [];
      if (params.fieldsMeta && params.fieldsMeta.length > 0) {
        for (const f of params.fieldsMeta) {
          if ((!f.orgTable || f.orgTable === cleanTable) && f.name in params.row) {
            const colOrg = f.orgName || f.name;
            if (!matchColumns.some(m => m.col === colOrg)) {
              matchColumns.push({ col: colOrg, value: params.row[f.name] });
            }
          }
        }
      } else {
        for (const [key, val] of Object.entries(params.row)) {
          matchColumns.push({ col: key, value: val });
        }
      }

      if (matchColumns.length === 0) {
        throw new Error('No hay columnas suficientes en la fila para identificar el registro a eliminar de forma segura.');
      }

      const whereClauses: string[] = [];
      const whereParams: any[] = [];
      for (const col of matchColumns) {
        if (col.value === null || col.value === undefined) {
          whereClauses.push(`${escapeId(col.col)} IS NULL`);
        } else {
          whereClauses.push(`${escapeId(col.col)} = ?`);
          whereParams.push(col.value);
        }
      }
      const whereSql = whereClauses.join(' AND ');

      // SAFETY CHECK: Ensure exactly 1 row matches!
      const [countRows] = await conn.query(
        `SELECT COUNT(*) AS total_matches FROM ${tableRef} WHERE ${whereSql};`,
        whereParams
      );
      const totalMatches = Number((countRows as any[])[0]?.total_matches || 0);

      if (totalMatches === 0) {
        throw new Error('No se encontró ninguna fila que coincida con los valores indicados para eliminar.');
      }

      if (totalMatches > 1) {
        throw new Error(
          `Eliminación bloqueada por seguridad: Se encontraron ${totalMatches} filas idénticas con estos mismos valores porque la consulta no incluye la Clave Primaria (Primary Key). Para evitar borrar otras filas por accidente, incluye la clave primaria en la consulta SQL (ej: SELECT id, ...).`
        );
      }

      const deleteSql = `DELETE FROM ${tableRef} WHERE ${whereSql} LIMIT 1;`;
      const [deleteRes] = await conn.query(deleteSql, whereParams);
      const affected = (deleteRes as any)?.affectedRows ?? 1;

      return {
        affectedRows: affected,
        sql: deleteSql,
        primaryKeysUsed: [],
        usedStrategy: 'full_row_match'
      };
    });
  }

  public async insertRow(params: {
    db?: string;
    table: string;
    values: Record<string, any>;
    fieldsMeta?: {
      name: string;
      orgName: string;
      table: string;
      orgTable: string;
      db: string;
      isPrimary?: boolean;
    }[];
  }): Promise<{
    affectedRows: number;
    insertId?: number | string;
    sql: string;
    insertedRow: Record<string, any>;
  }> {
    return this.executeWithAutoReconnect(async (conn) => {
      const cleanTable = (params.table || '').replace(/[`'"]/g, '').trim();
      const targetDb = (params.db || this.currentConfig?.database || '').replace(/[`'"]/g, '').trim();

      if (!cleanTable) {
        throw new Error('No se especificó la tabla en la que se desea insertar la fila.');
      }

      const escapeId = (id: string) => '`' + id.replace(/`/g, '``') + '`';
      const tableRef = targetDb ? `${escapeId(targetDb)}.${escapeId(cleanTable)}` : escapeId(cleanTable);

      const cols: string[] = [];
      const placeholders: string[] = [];
      const values: any[] = [];
      const insertedRow: Record<string, any> = {};
      const sqlExprCols: { col: string; expr: string }[] = [];

      for (const [colName, val] of Object.entries(params.values)) {
        if (val !== undefined && val !== null && typeof val === 'object' && val.__isDefault) {
          continue;
        }
        if (val === undefined) {
          continue;
        }

        const cleanCol = colName.replace(/[`'"]/g, '').trim();
        const sqlExpr = this.parseSqlTemporalExpression(val);
        cols.push(escapeId(cleanCol));
        if (sqlExpr) {
          placeholders.push(sqlExpr);
          insertedRow[cleanCol] = sqlExpr;
          sqlExprCols.push({ col: cleanCol, expr: sqlExpr });
        } else {
          placeholders.push('?');
          values.push(val);
          insertedRow[cleanCol] = val;
        }
      }

      let insertSql: string;
      if (cols.length === 0) {
        insertSql = `INSERT INTO ${tableRef} () VALUES ();`;
      } else {
        insertSql = `INSERT INTO ${tableRef} (${cols.join(', ')}) VALUES (${placeholders.join(', ')});`;
      }

      const [insertRes] = await conn.query(insertSql, values);
      const insertId = (insertRes as any)?.insertId;
      const affected = (insertRes as any)?.affectedRows ?? 1;

      let refetched = false;

      // Try to re-fetch the complete row if insertId was generated
      if (insertId && Number(insertId) > 0) {
        try {
          let pkCol: string | null = null;
          const [pkRows] = await conn.query(`SHOW KEYS FROM ${tableRef} WHERE Key_name = 'PRIMARY';`);
          if (Array.isArray(pkRows) && pkRows.length === 1) {
            pkCol = (pkRows[0] as any).Column_name || (pkRows[0] as any).column_name || (pkRows[0] as any).COLUMN_NAME;
          }
          if (!pkCol && params.fieldsMeta) {
            const pks = params.fieldsMeta.filter(f => (f.orgTable === cleanTable || !f.orgTable) && f.isPrimary);
            if (pks.length === 1) {
              pkCol = pks[0].orgName || pks[0].name;
            }
          }

          if (pkCol) {
            insertedRow[pkCol] = insertId;
            const [selectedRows] = await conn.query(`SELECT * FROM ${tableRef} WHERE ${escapeId(pkCol)} = ? LIMIT 1;`, [insertId]);
            if (Array.isArray(selectedRows) && selectedRows.length > 0) {
              Object.assign(insertedRow, selectedRows[0]);
              refetched = true;
            }
          }
        } catch {
          // If query fails, insertedRow already has user values
        }
      } else if (Object.keys(insertedRow).length > 0) {
        // If no insertId, try to fetch via PK if all PK columns were supplied
        try {
          let pkCols: string[] = [];
          const [pkRows] = await conn.query(`SHOW KEYS FROM ${tableRef} WHERE Key_name = 'PRIMARY';`);
          if (Array.isArray(pkRows) && pkRows.length > 0) {
            pkCols = (pkRows as any[]).map(r => r.Column_name || r.column_name || r.COLUMN_NAME).filter(Boolean);
          }
          if (pkCols.length > 0 && pkCols.every(k => k in insertedRow && insertedRow[k] !== undefined)) {
            const whereSql = pkCols.map(k => `${escapeId(k)} = ?`).join(' AND ');
            const whereVals = pkCols.map(k => insertedRow[k]);
            const [fetched] = await conn.query(`SELECT * FROM ${tableRef} WHERE ${whereSql} LIMIT 1;`, whereVals);
            if (Array.isArray(fetched) && fetched.length > 0) {
              Object.assign(insertedRow, fetched[0]);
              refetched = true;
            }
          }
        } catch {
          // Non-fatal
        }
      }

      if (!refetched && sqlExprCols.length > 0) {
        try {
          const selectExprs = sqlExprCols.map((item, i) => `${item.expr} AS \`v_${i}\``).join(', ');
          const [exprRows] = await conn.query(`SELECT ${selectExprs};`);
          if (Array.isArray(exprRows) && exprRows.length > 0) {
            const first = exprRows[0] as any;
            sqlExprCols.forEach((item, i) => {
              if (`v_${i}` in first) {
                insertedRow[item.col] = first[`v_${i}`];
              }
            });
          }
        } catch {
          // Non-fatal
        }
      }

      for (const k of Object.keys(insertedRow)) {
        insertedRow[k] = this.formatValue(insertedRow[k]);
      }

      return {
        affectedRows: affected,
        insertId: insertId || undefined,
        sql: insertSql,
        insertedRow
      };
    });
  }

  public splitSqlStatements(script: string): string[] {
    const statements: string[] = [];
    let current = '';
    let inSingleQuote = false;
    let inDoubleQuote = false;
    let inBacktick = false;
    let inBlockComment = false;
    let inLineComment = false;
    let delimiter = ';';

    const lines = script.split('\n');
    for (const line of lines) {
      const trimmedLine = line.trim();
      const delimMatch = trimmedLine.match(/^DELIMITER\s+(.+)$/i);
      if (delimMatch && !inBlockComment) {
        delimiter = delimMatch[1].trim();
        continue;
      }

      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        const nextChar = line[i + 1] || '';

        // Line comments: -- or #
        if (!inSingleQuote && !inDoubleQuote && !inBacktick && !inBlockComment) {
          if ((char === '-' && nextChar === '-') || char === '#') {
            inLineComment = true;
            break;
          }
        }

        // Block comments /* */
        if (!inSingleQuote && !inDoubleQuote && !inBacktick && !inLineComment && char === '/' && nextChar === '*') {
          inBlockComment = true;
          i++;
          continue;
        }
        if (inBlockComment) {
          if (char === '*' && nextChar === '/') {
            inBlockComment = false;
            i++;
          }
          continue;
        }

        // Quotes
        if (char === "'" && !inDoubleQuote && !inBacktick) {
          if (line[i - 1] !== '\\') inSingleQuote = !inSingleQuote;
          current += char;
          continue;
        }
        if (char === '"' && !inSingleQuote && !inBacktick) {
          if (line[i - 1] !== '\\') inDoubleQuote = !inDoubleQuote;
          current += char;
          continue;
        }
        if (char === '`' && !inSingleQuote && !inDoubleQuote) {
          inBacktick = !inBacktick;
          current += char;
          continue;
        }

        // Delimiter check
        if (!inSingleQuote && !inDoubleQuote && !inBacktick && !inBlockComment) {
          if (line.substring(i, i + delimiter.length) === delimiter) {
            if (current.trim()) {
              statements.push(current.trim());
            }
            current = '';
            i += delimiter.length - 1;
            continue;
          }
        }

        current += char;
      }

      if (!inBlockComment && !inLineComment) {
        current += '\n';
      }
      inLineComment = false;
    }

    if (current.trim()) {
      statements.push(current.trim());
    }

    return statements;
  }

  public async executeScript(script: string): Promise<{ statementsExecuted: number; results: any[] }> {
    const statements = this.splitSqlStatements(script);
    const results: any[] = [];

    for (const stmt of statements) {
      if (!stmt.trim()) continue;
      const res = await this.executeQuery(stmt);
      results.push(res);
    }

    return {
      statementsExecuted: results.length,
      results
    };
  }

  public async getSchemaObjects(): Promise<{
    databases: string[];
    currentDatabase: string | null;
    tables: string[];
    views: string[];
    procedures: { name: string; inputs: number; outputs: number; inputParams?: string[] }[];
    functions: { name: string; returnType?: string }[];
    triggers: { name: string; table: string; event: string; timing: string }[];
    events: string[];
    columnsByTable: Record<string, string[]>;
    columnsDetailsByTable?: Record<string, {
      name: string;
      type: string;
      dataType: string;
      isPrimary: boolean;
      isNullable: boolean;
      isAutoIncrement: boolean;
      comment?: string;
    }[]>;
  }> {
    return this.executeWithAutoReconnect(async (conn) => {
      const currentDb = this.currentConfig?.database || null;
      const databases = await this.getDatabases();

      if (!currentDb) {
        return {
          databases,
          currentDatabase: null,
          tables: [],
          views: [],
          procedures: [],
          functions: [],
          triggers: [],
          events: [],
          columnsByTable: {},
          columnsDetailsByTable: {}
        };
      }

      // 1. Tables and Views
      const [fullTablesRows] = await conn.query(`SHOW FULL TABLES FROM \`${currentDb}\`;`);
      const tables: string[] = [];
      const views: string[] = [];

      if (Array.isArray(fullTablesRows)) {
        for (const row of fullTablesRows as any[]) {
          const values = Object.values(row);
          const name = values[0] as string;
          const type = (values[1] as string) || 'BASE TABLE';
          if (type.toUpperCase().includes('VIEW')) {
            views.push(name);
          } else {
            tables.push(name);
          }
        }
      }

      // 2. Procedures and Functions
      const [routinesRows] = await conn.query(
        `SELECT ROUTINE_NAME, ROUTINE_TYPE, DTD_IDENTIFIER 
         FROM information_schema.ROUTINES 
         WHERE ROUTINE_SCHEMA = ? 
         ORDER BY ROUTINE_NAME;`,
        [currentDb]
      );

      const procedures: { name: string; inputs: number; outputs: number; inputParams?: string[] }[] = [];
      const functions: { name: string; returnType?: string }[] = [];

      if (Array.isArray(routinesRows)) {
        for (const r of routinesRows as any[]) {
          if (r.ROUTINE_TYPE === 'PROCEDURE') {
            procedures.push({
              name: r.ROUTINE_NAME,
              inputs: 0,
              outputs: 0,
              inputParams: []
            });
          } else if (r.ROUTINE_TYPE === 'FUNCTION') {
            functions.push({
              name: r.ROUTINE_NAME,
              returnType: r.DTD_IDENTIFIER || 'VARCHAR'
            });
          }
        }
      }

      // Procedure parameters lookup from information_schema.PARAMETERS
      try {
        const [paramRows] = await conn.query(
          `SELECT SPECIFIC_NAME, PARAMETER_NAME, PARAMETER_MODE 
           FROM information_schema.PARAMETERS 
           WHERE SPECIFIC_SCHEMA = ? AND PARAMETER_NAME IS NOT NULL
           ORDER BY SPECIFIC_NAME, ORDINAL_POSITION;`,
          [currentDb]
        );
        if (Array.isArray(paramRows)) {
          for (const p of paramRows as any[]) {
            const proc = procedures.find(pr => pr.name === p.SPECIFIC_NAME);
            if (proc) {
              if (!proc.inputParams) proc.inputParams = [];
              proc.inputParams.push(p.PARAMETER_NAME);
              if (p.PARAMETER_MODE === 'IN' || p.PARAMETER_MODE === 'INOUT') proc.inputs++;
              if (p.PARAMETER_MODE === 'OUT' || p.PARAMETER_MODE === 'INOUT') proc.outputs++;
            }
          }
        }
      } catch {
        // Ignore if user lacks permissions on parameters
      }

      // 3. Triggers
      const [triggersRows] = await conn.query(
        `SELECT TRIGGER_NAME, EVENT_MANIPULATION, EVENT_OBJECT_TABLE, ACTION_TIMING 
         FROM information_schema.TRIGGERS 
         WHERE TRIGGER_SCHEMA = ? 
         ORDER BY TRIGGER_NAME;`,
        [currentDb]
      );
      const triggers: { name: string; table: string; event: string; timing: string }[] = [];
      if (Array.isArray(triggersRows)) {
        for (const t of triggersRows as any[]) {
          triggers.push({
            name: t.TRIGGER_NAME,
            table: t.EVENT_OBJECT_TABLE,
            event: t.EVENT_MANIPULATION,
            timing: t.ACTION_TIMING
          });
        }
      }

      // 4. Events
      let events: string[] = [];
      try {
        const [eventRows] = await conn.query(
          `SELECT EVENT_NAME FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ? ORDER BY EVENT_NAME;`,
          [currentDb]
        );
        if (Array.isArray(eventRows)) {
          events = (eventRows as any[]).map(e => e.EVENT_NAME);
        }
      } catch {
        // Events might not be enabled or user lacks grant
      }

      // 5. Columns and details by table (for autocomplete & object explorer)
      const columnsByTable: Record<string, string[]> = {};
      const columnsDetailsByTable: Record<string, Array<{
        name: string;
        type: string;
        dataType: string;
        isPrimary: boolean;
        isNullable: boolean;
        isAutoIncrement: boolean;
        comment?: string;
      }>> = {};

      try {
        const [colRows] = await conn.query(
          `SELECT 
             TABLE_NAME, 
             COLUMN_NAME, 
             COLUMN_TYPE, 
             DATA_TYPE, 
             IS_NULLABLE, 
             COLUMN_KEY, 
             EXTRA,
             COLUMN_COMMENT
           FROM information_schema.COLUMNS 
           WHERE TABLE_SCHEMA = ? 
           ORDER BY TABLE_NAME, ORDINAL_POSITION;`,
          [currentDb]
        );
        if (Array.isArray(colRows)) {
          for (const c of colRows as any[]) {
            const tName = c.TABLE_NAME;
            const cName = c.COLUMN_NAME;
            const cType = (c.COLUMN_TYPE || c.DATA_TYPE || '').toLowerCase();
            const dType = (c.DATA_TYPE || '').toLowerCase();
            const isPri = c.COLUMN_KEY === 'PRI';
            const isNull = c.IS_NULLABLE === 'YES';
            const isAuto = (c.EXTRA || '').toLowerCase().includes('auto_increment');
            const comment = c.COLUMN_COMMENT || undefined;

            if (!columnsByTable[tName]) columnsByTable[tName] = [];
            columnsByTable[tName].push(cName);

            if (!columnsDetailsByTable[tName]) columnsDetailsByTable[tName] = [];
            columnsDetailsByTable[tName].push({
              name: cName,
              type: cType,
              dataType: dType,
              isPrimary: isPri,
              isNullable: isNull,
              isAutoIncrement: isAuto,
              comment
            });
          }
        }
      } catch {
        // Fallback
      }

      return {
        databases,
        currentDatabase: currentDb,
        tables,
        views,
        procedures,
        functions,
        triggers,
        events,
        columnsByTable,
        columnsDetailsByTable
      };
    });
  }

  public async getTableDetails(tableName: string): Promise<MySqlTableDetails> {
    return this.executeWithAutoReconnect(async (conn) => {
      const currentDb = this.currentConfig?.database;
      if (!currentDb) {
        throw new Error('No hay base de datos seleccionada.');
      }

      const cleanTable = tableName.trim().replace(/`/g, '');

      // 1. Columns
      const [cols] = await conn.query(
        `SELECT 
           COLUMN_NAME, 
           ORDINAL_POSITION, 
           COLUMN_TYPE, 
           IS_NULLABLE, 
           COLUMN_DEFAULT, 
           COLUMN_KEY, 
           EXTRA, 
           COLUMN_COMMENT, 
           COLLATION_NAME 
         FROM information_schema.COLUMNS 
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? 
         ORDER BY ORDINAL_POSITION;`,
        [currentDb, cleanTable]
      );

      const columns: MySqlTableColumn[] = (cols as any[]).map(c => ({
        columnName: c.COLUMN_NAME,
        position: Number(c.ORDINAL_POSITION),
        fieldType: c.COLUMN_TYPE.toUpperCase(),
        isNullable: c.IS_NULLABLE === 'YES',
        defaultValue: c.COLUMN_DEFAULT !== null ? String(c.COLUMN_DEFAULT) : null,
        isPrimaryKey: c.COLUMN_KEY === 'PRI',
        isAutoIncrement: (c.EXTRA || '').toLowerCase().includes('auto_increment'),
        isUnique: c.COLUMN_KEY === 'UNI',
        comment: c.COLUMN_COMMENT || undefined,
        collation: c.COLLATION_NAME || undefined,
        extra: c.EXTRA || undefined
      }));

      // 2. Indexes
      const [idxRows] = await conn.query(`SHOW INDEX FROM \`${currentDb}\`.\`${cleanTable}\`;`);
      const indicesMap = new Map<string, { name: string; unique: boolean; fields: string[]; type: string }>();
      if (Array.isArray(idxRows)) {
        for (const row of idxRows as any[]) {
          const keyName = row.Key_name;
          const nonUnique = row.Non_unique;
          const colName = row.Column_name;
          const indexType = row.Index_type || 'BTREE';

          if (!indicesMap.has(keyName)) {
            indicesMap.set(keyName, {
              name: keyName,
              unique: Number(nonUnique) === 0,
              fields: [],
              type: indexType
            });
          }
          if (colName) {
            indicesMap.get(keyName)!.fields.push(colName);
          }
        }
      }

      // 3. Foreign Keys
      const [fkRows] = await conn.query(
        `SELECT 
           k.CONSTRAINT_NAME, 
           k.COLUMN_NAME, 
           k.REFERENCED_TABLE_NAME, 
           k.REFERENCED_COLUMN_NAME, 
           r.UPDATE_RULE, 
           r.DELETE_RULE 
         FROM information_schema.KEY_COLUMN_USAGE k
         LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r 
           ON k.CONSTRAINT_NAME = r.CONSTRAINT_NAME AND k.CONSTRAINT_SCHEMA = r.CONSTRAINT_SCHEMA
         WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL;`,
        [currentDb, cleanTable]
      );

      const foreignKeys: MySqlForeignKey[] = (fkRows as any[]).map(f => ({
        name: f.CONSTRAINT_NAME,
        column: f.COLUMN_NAME,
        referencedTable: f.REFERENCED_TABLE_NAME,
        referencedColumn: f.REFERENCED_COLUMN_NAME,
        updateRule: f.UPDATE_RULE,
        deleteRule: f.DELETE_RULE
      }));

      // 4. Triggers
      const [trigRows] = await conn.query(
        `SELECT TRIGGER_NAME, EVENT_MANIPULATION, ACTION_TIMING 
         FROM information_schema.TRIGGERS 
         WHERE TRIGGER_SCHEMA = ? AND EVENT_OBJECT_TABLE = ?;`,
        [currentDb, cleanTable]
      );
      const triggers = (trigRows as any[]).map(t => ({
        name: t.TRIGGER_NAME,
        event: t.EVENT_MANIPULATION,
        timing: t.ACTION_TIMING
      }));

      // 5. Native DDL from SHOW CREATE TABLE
      let ddl = '';
      try {
        const [ddlRows] = await conn.query(`SHOW CREATE TABLE \`${currentDb}\`.\`${cleanTable}\`;`);
        if (Array.isArray(ddlRows) && ddlRows[0]) {
          ddl = (ddlRows[0] as any)['Create Table'] || '';
        }
      } catch (err: any) {
        ddl = `-- Error al obtener DDL nativo: ${err.message}`;
      }

      // 6. Engine and Rows
      let engine = 'InnoDB';
      let rowsCount = 0;
      try {
        const [statusRows] = await conn.query(
          `SELECT ENGINE, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?;`,
          [currentDb, cleanTable]
        );
        if (Array.isArray(statusRows) && statusRows[0]) {
          engine = (statusRows[0] as any).ENGINE || 'InnoDB';
          rowsCount = Number((statusRows[0] as any).TABLE_ROWS) || 0;
        }
      } catch {}

      return {
        tableName: cleanTable,
        database: currentDb,
        engine,
        rows: rowsCount,
        columns,
        indices: Array.from(indicesMap.values()),
        foreignKeys,
        triggers,
        ddl
      };
    });
  }

  public async getObjectDdl(objectType: string, objectName: string): Promise<{ ddl: string; name: string; type: string }> {
    return this.executeWithAutoReconnect(async (conn) => {
      let currentDb = this.currentConfig?.database?.trim();
      if (!currentDb) {
        try {
          const [dbRows] = await conn.query('SELECT DATABASE() AS db;');
          currentDb = (dbRows as any[])[0]?.db || '';
          if (currentDb && this.currentConfig) {
            this.currentConfig.database = currentDb;
          }
        } catch {}
      }
      if (!currentDb) {
        throw new Error('No hay una base de datos activa seleccionada.');
      }

      const cleanName = objectName.trim().replace(/`/g, '');
      const typeUpper = objectType.trim().toUpperCase();

      const extractDdlField = (row: any, candidates: string[]): string => {
        if (!row || typeof row !== 'object') return '';
        const entries = Object.entries(row);
        for (const cand of candidates) {
          const found = entries.find(([k]) => k.toLowerCase() === cand.toLowerCase());
          if (found && found[1] != null && String(found[1]).trim() !== '') {
            return String(found[1]).trim();
          }
        }
        for (const cand of candidates) {
          const found = entries.find(([k]) => k.toLowerCase().includes(cand.toLowerCase()));
          if (found && found[1] != null && String(found[1]).trim() !== '') {
            return String(found[1]).trim();
          }
        }
        return '';
      };

      const reconstructRoutineFromSchema = async (type: 'PROCEDURE' | 'FUNCTION', name: string): Promise<string> => {
        try {
          const [routines] = await conn.query(
            'SELECT * FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? AND ROUTINE_NAME = ? AND ROUTINE_TYPE = ?;',
            [currentDb, name, type]
          );
          if (!Array.isArray(routines) || routines.length === 0) return '';
          const r = routines[0] as any;
          if (!r.ROUTINE_DEFINITION) return '';

          let definerClause = '';
          if (r.DEFINER) {
            const definerStr = String(r.DEFINER);
            if (definerStr.includes('@')) {
              const parts = definerStr.split('@');
              definerClause = `DEFINER=\`${parts[0].replace(/`/g, '')}\`@\`${parts[1].replace(/`/g, '')}\` `;
            } else {
              definerClause = `DEFINER=\`${definerStr.replace(/`/g, '')}\` `;
            }
          }

          const [params] = await conn.query(
            'SELECT * FROM information_schema.PARAMETERS WHERE SPECIFIC_SCHEMA = ? AND SPECIFIC_NAME = ? ORDER BY ORDINAL_POSITION;',
            [currentDb, name]
          );

          let paramClause = '';
          if (type === 'PROCEDURE') {
            const pList = (Array.isArray(params) ? params : [])
              .filter((p: any) => p.PARAMETER_NAME)
              .map((p: any) => `${p.PARAMETER_MODE || 'IN'} \`${p.PARAMETER_NAME}\` ${p.DTD_IDENTIFIER || p.DATA_TYPE}`);
            paramClause = `(${pList.join(', ')})`;
          } else {
            const pList = (Array.isArray(params) ? params : [])
              .filter((p: any) => p.PARAMETER_NAME)
              .map((p: any) => `\`${p.PARAMETER_NAME}\` ${p.DTD_IDENTIFIER || p.DATA_TYPE}`);
            paramClause = `(${pList.join(', ')}) RETURNS ${r.DTD_IDENTIFIER || r.DATA_TYPE || 'VARCHAR(255)'}`;
          }

          const deterministic = r.IS_DETERMINISTIC === 'YES' ? '\n    DETERMINISTIC' : '';
          const sqlSecurity = r.SECURITY_TYPE ? `\n    SQL SECURITY ${r.SECURITY_TYPE}` : '';
          const dataAccess = r.SQL_DATA_ACCESS ? `\n    ${r.SQL_DATA_ACCESS}` : '';
          const comment = r.ROUTINE_COMMENT ? `\n    COMMENT '${String(r.ROUTINE_COMMENT).replace(/'/g, "\\'")}'` : '';

          return `CREATE ${definerClause}${type} \`${name}\`${paramClause}${deterministic}${sqlSecurity}${dataAccess}${comment}\n${r.ROUTINE_DEFINITION}`;
        } catch (e) {
          console.error('Error in reconstructRoutineFromSchema:', e);
          return '';
        }
      };

      if (typeUpper === 'TABLE') {
        const details = await this.getTableDetails(cleanName);
        return { ddl: details.ddl, name: cleanName, type: 'TABLE' };
      }

      if (typeUpper === 'VIEW') {
        let ddl = '';
        try {
          const [rows] = await conn.query(`SHOW CREATE VIEW \`${currentDb}\`.\`${cleanName}\`;`);
          ddl = extractDdlField((rows as any[])[0], ['Create View']);
        } catch {
          try {
            const [rows] = await conn.query(`SHOW CREATE VIEW \`${cleanName}\`;`);
            ddl = extractDdlField((rows as any[])[0], ['Create View']);
          } catch {}
        }

        if (!ddl) {
          throw new Error(`No se pudo obtener el DDL de la vista '${cleanName}'.`);
        }

        const cleanDdl = ddl.trim().endsWith(';') ? ddl.trim() : ddl.trim() + ';';
        return { ddl: cleanDdl + '\n', name: cleanName, type: 'VIEW' };
      }

      if (typeUpper === 'PROCEDURE') {
        let ddl = '';
        try {
          const [rows] = await conn.query(`SHOW CREATE PROCEDURE \`${currentDb}\`.\`${cleanName}\`;`);
          ddl = extractDdlField((rows as any[])[0], ['Create Procedure']);
        } catch {
          try {
            const [rows] = await conn.query(`SHOW CREATE PROCEDURE \`${cleanName}\`;`);
            ddl = extractDdlField((rows as any[])[0], ['Create Procedure']);
          } catch {}
        }

        if (!ddl) {
          ddl = await reconstructRoutineFromSchema('PROCEDURE', cleanName);
        }

        if (!ddl) {
          throw new Error(`No se pudo obtener el código del procedimiento almacenado '${cleanName}'. Verifique permisos del usuario.`);
        }

        const fullDdl = `DELIMITER ;;\n\nDROP PROCEDURE IF EXISTS \`${cleanName}\`;;\n\n${ddl};;\n\nDELIMITER ;\n`;
        return { ddl: fullDdl, name: cleanName, type: 'PROCEDURE' };
      }

      if (typeUpper === 'FUNCTION') {
        let ddl = '';
        try {
          const [rows] = await conn.query(`SHOW CREATE FUNCTION \`${currentDb}\`.\`${cleanName}\`;`);
          ddl = extractDdlField((rows as any[])[0], ['Create Function']);
        } catch {
          try {
            const [rows] = await conn.query(`SHOW CREATE FUNCTION \`${cleanName}\`;`);
            ddl = extractDdlField((rows as any[])[0], ['Create Function']);
          } catch {}
        }

        if (!ddl) {
          ddl = await reconstructRoutineFromSchema('FUNCTION', cleanName);
        }

        if (!ddl) {
          throw new Error(`No se pudo obtener el código de la función '${cleanName}'. Verifique permisos del usuario.`);
        }

        const fullDdl = `DELIMITER ;;\n\nDROP FUNCTION IF EXISTS \`${cleanName}\`;;\n\n${ddl};;\n\nDELIMITER ;\n`;
        return { ddl: fullDdl, name: cleanName, type: 'FUNCTION' };
      }

      if (typeUpper === 'TRIGGER') {
        let ddl = '';
        try {
          const [rows] = await conn.query(`SHOW CREATE TRIGGER \`${currentDb}\`.\`${cleanName}\`;`);
          ddl = extractDdlField((rows as any[])[0], ['SQL Original Statement', 'Create Trigger']);
        } catch {
          try {
            const [rows] = await conn.query(`SHOW CREATE TRIGGER \`${cleanName}\`;`);
            ddl = extractDdlField((rows as any[])[0], ['SQL Original Statement', 'Create Trigger']);
          } catch {}
        }

        if (!ddl) {
          throw new Error(`No se pudo obtener el código del disparador (trigger) '${cleanName}'.`);
        }

        const fullDdl = `DELIMITER ;;\n\nDROP TRIGGER IF EXISTS \`${cleanName}\`;;\n\n${ddl};;\n\nDELIMITER ;\n`;
        return { ddl: fullDdl, name: cleanName, type: 'TRIGGER' };
      }

      if (typeUpper === 'EVENT') {
        let ddl = '';
        try {
          const [rows] = await conn.query(`SHOW CREATE EVENT \`${currentDb}\`.\`${cleanName}\`;`);
          ddl = extractDdlField((rows as any[])[0], ['Create Event']);
        } catch {
          try {
            const [rows] = await conn.query(`SHOW CREATE EVENT \`${cleanName}\`;`);
            ddl = extractDdlField((rows as any[])[0], ['Create Event']);
          } catch {}
        }

        if (!ddl) {
          throw new Error(`No se pudo obtener el código del evento programado '${cleanName}'.`);
        }

        const fullDdl = `DROP EVENT IF EXISTS \`${cleanName}\`;\n\n${ddl};\n`;
        return { ddl: fullDdl, name: cleanName, type: 'EVENT' };
      }

      throw new Error(`Tipo de objeto '${objectType}' no soportado.`);
    });
  }
}
