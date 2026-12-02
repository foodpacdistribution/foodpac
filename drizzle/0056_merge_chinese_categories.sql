-- Products whose category was typed as a standard range's Chinese name (e.g. 外卖餐盒) join that
-- range under its English name, which the website's menu and links use (lib/categories.ts).
UPDATE "products" SET "category" = 'Takeaway containers', "updated_at" = now() WHERE btrim("category") = '外卖餐盒';--> statement-breakpoint
UPDATE "products" SET "category" = 'Cups & lids', "updated_at" = now() WHERE btrim("category") = '杯子与杯盖';--> statement-breakpoint
UPDATE "products" SET "category" = 'Bags & wraps', "updated_at" = now() WHERE btrim("category") = '袋子与包装';--> statement-breakpoint
UPDATE "products" SET "category" = 'Cutlery & napkins', "updated_at" = now() WHERE btrim("category") = '餐具与纸巾';--> statement-breakpoint
UPDATE "products" SET "category" = 'Cleaning & hygiene', "updated_at" = now() WHERE btrim("category") = '清洁卫生';--> statement-breakpoint
UPDATE "products" SET "category" = 'Pantry & dry goods', "updated_at" = now() WHERE btrim("category") = '调料与干货';--> statement-breakpoint
UPDATE "products" SET "category" = 'Frozen food', "updated_at" = now() WHERE btrim("category") = '冷冻食品';
