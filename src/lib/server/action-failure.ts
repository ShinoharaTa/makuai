import { error, fail } from '@sveltejs/kit';
import type { ServiceError } from './services/errors';

// ServiceError を form action の返り値に変換する。
// イベント不在・主催者以外はページごとエラーにし(error を throw)、それ以外は fail で返す。
export function actionFailure(e: ServiceError) {
	switch (e.code) {
		case 'event_not_found':
			error(404, e.message);
		case 'not_owner':
			error(403, e.message);
		case 'group_forbidden':
			return fail(403, { message: e.message });
		case 'connection_not_found':
			return fail(404, { message: e.message });
		case 'conflict':
			return fail(409, { message: e.message });
		case 'invalid':
			return fail(400, { message: e.message });
		case 'internal':
			return fail(500, { message: e.message });
	}
}
