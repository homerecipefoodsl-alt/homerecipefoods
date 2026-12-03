declare module 'bun:test' {
  export function describe(name: string, fn: () => void | Promise<void>): void;
  export function it(name: string, fn: () => void | Promise<void>): void;
  export function test(name: string, fn: () => void | Promise<void>): void;
  export interface Matchers<T = unknown> {
    toBe(expected: T): void;
    toEqual(expected: unknown): void;
    toContain(expected: string): void;
    toMatch(expected: RegExp | string): void;
    toBeDefined(): void;
  }
  export function expect<T = unknown>(actual: T): Matchers<T>;
}

declare module 'bun:sqlite' {
  export type SQLQueryBindings = string | number | bigint | boolean | null | Uint8Array;
  export interface Statement<ReturnType = Record<string, unknown>, ParamsType extends SQLQueryBindings[] = SQLQueryBindings[]> {
    get(...params: ParamsType): ReturnType | null;
    all(...params: ParamsType): ReturnType[];
    run(...params: ParamsType): { changes: number; lastInsertRowid: number | bigint };
  }
  export class Database {
    constructor(filename?: string, options?: number | { readonly?: boolean; create?: boolean; readwrite?: boolean });
    exec(sql: string): this;
    query<ReturnType = Record<string, unknown>, ParamsType extends SQLQueryBindings[] = SQLQueryBindings[]>(sql: string): Statement<ReturnType, ParamsType>;
    close(throwOnError?: boolean): void;
  }
}

