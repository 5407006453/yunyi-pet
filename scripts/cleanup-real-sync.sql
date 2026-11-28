-- 清理 2026-11-25 staging 真实联调写入的测试数据
-- 仅用于 MHak-tools-staging（ref: vjrzmbqyeiywttelurtj）
-- 禁止在 MHak-tools 生产库执行
--
-- 测试账号：hybh@qq.com
-- user_id：2f3ab0e8-9818-4521-8415-63011f46fc45
--
-- 说明：
-- - trade_records 使用 yunyi- 前缀
-- - inventory_items 使用 inv- 前缀，所以单独按 ID 清理
-- - 使用精确 ID，避免误删产品方已录入的产出记录

begin;

delete from public.trade_records
where user_id = '2f3ab0e8-9818-4521-8415-63011f46fc45'
  and id in (
    'yunyi-1n1qnw0',
    'yunyi-1sw04er'
  )
returning id, type, server_type, buy_price, sell_price;

-- inv-1oqhe0b：上一轮测试写入的 修炼果（buy）
-- inv-0ms68l7：本轮测试写入的 金柳露（asset）
delete from public.inventory_items
where user_id = '2f3ab0e8-9818-4521-8415-63011f46fc45'
  and id in (
    'inv-1oqhe0b',
    'inv-0ms68l7'
  )
returning id, name, source, server_type, stock, mhb_price;

commit;

-- 预期：
-- trade_records 删除 2 行
-- inventory_items 删除 2 行
