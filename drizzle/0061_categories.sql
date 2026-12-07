CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"name_zh" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"description_zh" text DEFAULT '' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"show_in_menu" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
-- The ranges the website had built in, in their menu order, with their descriptions in both languages.
INSERT INTO "categories" ("name", "name_zh", "description", "description_zh", "sort_order") VALUES
('Takeaway containers', '外卖餐盒', 'Plastic, kraft and compostable boxes, bowls and lids in every size you pack.', '塑料、牛皮纸和可降解的餐盒、碗与盖子,尺寸齐全。', 0),
('Cups & lids', '杯子与杯盖', 'Hot and cold cups, sleeves, carriers and straws for coffee and drinks.', '冷热饮杯、杯套、杯托和吸管,咖啡饮品一应俱全。', 1),
('Bags & wraps', '袋子与包装', 'Carry bags, paper bags, film, foil and baking paper for the counter and the kitchen.', '手提袋、纸袋、保鲜膜、锡纸和烘焙纸,前台后厨都适用。', 2),
('Cutlery & napkins', '餐具与纸巾', 'Wooden and plastic cutlery, napkins, portion cups and serving essentials.', '木质和塑料餐具、纸巾、酱料杯等用餐必备。', 3),
('Cleaning & hygiene', '清洁卫生', 'Gloves, sanitiser, chemicals and paper towel to keep the kitchen compliant.', '手套、消毒液、清洁剂和擦手纸,保持厨房卫生合规。', 4),
('Pantry & dry goods', '调料与干货', 'Sauces, oils, condiments and dry staples so one delivery covers more of your list.', '酱料、食用油、调味品和干货,一次配送满足更多需求。', 5),
('Frozen food', '冷冻食品', 'Dim sims, dumplings, edamame, smoked salmon and other frozen lines for the kitchen.', '点心、饺子、毛豆、烟熏三文鱼等冷冻食品，满足后厨所需。', 6)
ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
-- Any other category products already use, after them in A–Z order.
INSERT INTO "categories" ("name", "sort_order")
SELECT c, 100 + (row_number() OVER (ORDER BY c))::int FROM (SELECT DISTINCT "category" AS c FROM "products" WHERE trim("category") <> '') x
ON CONFLICT ("name") DO NOTHING;
