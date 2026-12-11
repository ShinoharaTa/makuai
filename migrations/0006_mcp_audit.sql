CREATE TABLE `mcp_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`tool` text NOT NULL,
	`event_id` text,
	`outcome` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mcp_audit_user_created_idx` ON `mcp_audit` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `mcp_audit_created_idx` ON `mcp_audit` (`created_at`);--> statement-breakpoint
-- 登録済みのクライアント(DCR)の scopes は登録時のサーバ設定の写しなので、answers:write を足す。
-- 足さないと、前からつないでいた接続が answers:write を求めたときに認可要求が invalid_scope になる。
-- 値は Better Auth の drizzle アダプタが書く形(JSON 配列を JSON 文字列にしたもの)
UPDATE `oauth_client` SET `scopes` = '"[\"offline_access\",\"events:read\",\"answers:write\"]"'
WHERE `scopes` = '"[\"offline_access\",\"events:read\"]"';
