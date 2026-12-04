-- supabase/next-counts.sql: 個人を見分けない、1日ごとの数（2026-12-04）
--
-- 何のため: 「どれくらい開かれているか」「読んだあと次の問いへ進んだか」を、だれが、を持たずに数える。
--   端末の印（client_hash）・IP・時刻は残さない。残るのは「その日・その出来事が何回あったか」だけ。
--   「同じ人が次へ進んだか」は端末の中で数え、決まった名前の出来事の +1 だけがここに届く（web/js/counts.mjs）。
-- 流す順: staff-review.sql のあと（運営の印の確かめ toi_staff_device を使う）。何度流してもよい。ほかの表・関数は書き換えない。
-- テスト: supabase/tests/next-counts.test.mjs

do $$ begin
  if to_regprocedure('toi_staff_device(text, text)') is null then raise exception 'staff-review.sql を先に流してください'; end if;
end $$;

create table if not exists next_counts (
  day   date not null,               -- 日本時間の日付
  event text not null,               -- 出来事の名前（toi_next_count_events にあるものだけ）
  side  text not null default '',    -- teen（問いを出す側）／adult（応える側）／''
  src   text not null default '',    -- 入口（?src= の値。英数とハイフン 24字まで）
  n     int  not null default 0,
  primary key (day, event, side, src)
);
alter table next_counts enable row level security;
revoke all on next_counts from anon, authenticated;

-- 受ける出来事の名前（増やすときはここと web/js/counts.mjs の EVENTS の両方。web/tests/counts.test.mjs が突き合わせる）
create or replace function toi_next_count_events() returns text[]
language sql immutable as $$
  select array['open','q_open','view','more','q2','q3','cross','next_tap','note_after','ask_after',
               'think','ask','reply','stop','back7','notify','standalone','push_ok'];
$$;

-- +1 する。知らない名前・上限を超えた分は黙って捨てる（false を返すだけ。画面は結果を見ない）
--   1つの出来事は1日 5,000 まで（いたずらで膨らませても、表もほかの日の数も壊れない）
--   入口（src）は1日 30 種類まで。超えた分は other にまとめる
create or replace function next_count(p_event text, p_side text default '', p_src text default '') returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare
  v_day  date := (now() at time zone 'Asia/Tokyo')::date;
  v_side text := case when p_side in ('teen', 'adult') then p_side else '' end;
  v_src  text := lower(coalesce(p_src, ''));
begin
  if p_event is null or not (p_event = any(toi_next_count_events())) then return false; end if;
  if v_src !~ '^[a-z0-9-]{1,24}$' then v_src := ''; end if;
  if (select coalesce(sum(n), 0) from next_counts where day = v_day and event = p_event) >= 5000 then return false; end if;
  if v_src <> '' and not exists (select 1 from next_counts where day = v_day and src = v_src)
     and (select count(distinct src) from next_counts where day = v_day and src <> '') >= 30 then v_src := 'other'; end if;
  insert into next_counts (day, event, side, src, n) values (v_day, p_event, v_side, v_src, 1)
  on conflict (day, event, side, src) do update set n = next_counts.n + 1;
  return true;
end;
$$;

-- 運営が読む（運営の印が要る）。直近 p_days 日ぶんの行をそのまま返す。割り算は読む側（scripts/counts-report.mjs）でする
create or replace function staff_counts(p_token text, p_days int default 28) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_to   date := (now() at time zone 'Asia/Tokyo')::date;
  v_from date := v_to - (greatest(1, least(coalesce(p_days, 28), 366)) - 1);
begin
  perform toi_staff_device(p_token);
  return jsonb_build_object('from', v_from, 'to', v_to,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'event', event, 'side', side, 'src', src, 'n', n) order by day, event, side, src)
                        from next_counts where day between v_from and v_to), '[]'::jsonb));
end;
$$;

revoke execute on function toi_next_count_events() from public, anon, authenticated;
revoke execute on function next_count(text, text, text), staff_counts(text, int) from public;
grant execute on function next_count(text, text, text), staff_counts(text, int) to anon, authenticated;
