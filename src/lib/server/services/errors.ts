// services の戻り値。Web(form action)と MCP の両方から使うため SvelteKit に依存しない。
// HTTP への変換は src/lib/server/action-failure.ts が担う。

export type ServiceErrorCode =
	| 'event_not_found'
	| 'not_owner'
	| 'group_forbidden'
	| 'connection_not_found'
	| 'conflict'
	| 'invalid'
	| 'internal';

export type ServiceError = { code: ServiceErrorCode; message: string };

export type Result<T> = { ok: true; value: T } | { ok: false; error: ServiceError };

export function ok<T>(value: T): Result<T> {
	return { ok: true, value };
}

export function err<T = never>(code: ServiceErrorCode, message: string): Result<T> {
	return { ok: false, error: { code, message } };
}

// 操作する本人。ログイン済みであることは呼び出し側(ルート)が保証する
export type Actor = { userId: string };
