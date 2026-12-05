-- supabase/next-counts.sql: 個人を見分けない、1日ごとの数（2026-12-04）と、施策の群ごとの数（2026-12-05）
--
-- 何のため: 「どれくらい開かれているか」「読んだあと次の問いへ進んだか」を、だれが、を持たずに数える。
--   端末の印（client_hash）・IP・時刻は残さない。残るのは「その日・その出来事が何回あったか」だけ。
--   「同じ人が次へ進んだか」は端末の中で数え、決まった名前の出来事の +1 だけがここに届く（web/js/counts.mjs）。
-- 施策（2026-12-05 本人「こういう施策とその結果を取得して方向性もきめていきたい」）:
--   端末の中で群（例: 読了率を見せる／見せない）を振り分け、同じ +1 に群の名前を付けて送る（web/js/experiments.mjs）。
--   ここに残るのは「その日・その群で・その出来事が何回あったか」だけ。仮説と続ける／やめるの線は AIOS の施策台帳に書く。
-- 流す順: staff-review.sql のあと（運営の印の確かめ toi_staff_device を使う）。何度流してもよい（前の版を流したあとでもよい）。ほかの表・関数は書き換えない。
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
  arm   text not null default '',    -- 施策の群（'<施策>:<群>'。施策の外の数は ''）。端末ごとの印ではなく、群の名前だけ
  primary key (day, event, side, src, arm)
);
-- 施策の群（arm）は 2026-12-05 に足した。前の版を流したあとの表にも足す
alter table next_counts add column if not exists arm text not null default '';
do $$ declare v_pk text; begin
  select c.conname into v_pk from pg_constraint c where c.conrelid = 'next_counts'::regclass and c.contype = 'p';
  if v_pk is not null and not exists (select 1 from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
                                       where c.conname = v_pk and c.conrelid = 'next_counts'::regclass and a.attname = 'arm') then
    execute format('alter table next_counts drop constraint %I', v_pk);
    alter table next_counts add primary key (day, event, side, src, arm);
  end if;
end $$;
alter table next_counts enable row level security;
revoke all on next_counts from anon, authenticated;

-- いま動いている施策と、その群だけを置く。仮説・続ける／やめるの線・結果は AIOS の施策台帳（toi-corner/specs/experiments.md）
create table if not exists next_experiments (
  id      text primary key check (id ~ '^[a-z0-9]{1,12}$'),
  arms    text[] not null check (cardinality(arms) between 2 and 4),
  active  boolean not null default false,
  started date,
  ends    date
);
alter table next_experiments enable row level security;
revoke all on next_experiments from anon, authenticated;

-- 受ける出来事の名前（増やすときはここと web/js/counts.mjs の EVENTS の両方。web/tests/counts.test.mjs が突き合わせる）
--   read_end（12-05）: 問いを1つ、返事まで読み切った（その訪問で1回）。read3: その訪問で3つ読み切った
create or replace function toi_next_count_events() returns text[]
language sql immutable as $$
  select array['open','q_open','view','more','q2','q3','cross','next_tap','note_after','ask_after',
               'think','ask','reply','stop','back7','notify','standalone','push_ok','read_end','read3'];
$$;

-- +1 する。知らない名前・上限を超えた分は黙って捨てる（false を返すだけ。画面は結果を見ない）
--   1つの出来事は1日・1つの群で 5,000 まで（いたずらで膨らませても、表もほかの日の数も壊れない）
--   入口（src）は1日 30 種類まで。超えた分は other にまとめる
--   群（p_arm）は、いま動いている施策の群だけ受ける。知らない群は、その +1 ごと捨てる（施策の外の数は、画面が群なしで別に送る）
drop function if exists next_count(text, text, text);
create or replace function next_count(p_event text, p_side text default '', p_src text default '', p_arm text default '') returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare
  v_day  date := (now() at time zone 'Asia/Tokyo')::date;
  v_side text := case when p_side in ('teen', 'adult') then p_side else '' end;
  v_src  text := lower(coalesce(p_src, ''));
  v_arm  text := coalesce(p_arm, '');
begin
  if p_event is null or not (p_event = any(toi_next_count_events())) then return false; end if;
  if v_arm <> '' and not exists (select 1 from next_experiments e where e.active and v_arm = any(array(select e.id || ':' || a from unnest(e.arms) a))) then return false; end if;
  if v_src !~ '^[a-z0-9-]{1,24}$' then v_src := ''; end if;
  if (select coalesce(sum(n), 0) from next_counts where day = v_day and event = p_event and arm = v_arm) >= 5000 then return false; end if;
  if v_src <> '' and not exists (select 1 from next_counts where day = v_day and src = v_src)
     and (select count(distinct src) from next_counts where day = v_day and src <> '') >= 30 then v_src := 'other'; end if;
  insert into next_counts (day, event, side, src, arm, n) values (v_day, p_event, v_side, v_src, v_arm, 1)
  on conflict (day, event, side, src, arm) do update set n = next_counts.n + 1;
  return true;
end;
$$;

-- いま動いている施策（だれでも読める。群の振り分けに使う。中身は施策の名前と群の名前だけ）
create or replace function next_experiments_on() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'arms', to_jsonb(arms)) order by id), '[]'::jsonb)
    from next_experiments where active and (ends is null or ends >= (now() at time zone 'Asia/Tokyo')::date);
$$;

-- 運営が施策を始める・止める（運営の印が要る。scripts/experiment.mjs から）
--   始めるときは群を決めて active。止めても数は消えない（あとで読める）。同じ id で群を変えると前の数と混ざるので、変えるなら新しい id
create or replace function staff_experiment(p_token text, p_id text, p_arms text[], p_active boolean, p_ends date default null) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_old text[];
begin
  perform toi_staff_device(p_token);
  select arms into v_old from next_experiments where id = p_id;
  if v_old is not null and v_old <> p_arms then raise exception 'arms_changed'; end if;
  if exists (select 1 from unnest(p_arms) a where a !~ '^[a-z0-9]{1,12}$') then raise exception 'bad_arm'; end if;
  insert into next_experiments (id, arms, active, started, ends)
    values (p_id, p_arms, p_active, case when p_active then (now() at time zone 'Asia/Tokyo')::date end, p_ends)
  on conflict (id) do update set active = excluded.active, ends = coalesce(excluded.ends, next_experiments.ends),
    started = coalesce(next_experiments.started, excluded.started);
  return (select jsonb_build_object('id', id, 'arms', to_jsonb(arms), 'active', active, 'started', started, 'ends', ends) from next_experiments where id = p_id);
end;
$$;

-- 運営が読む（運営の印が要る）。直近 p_days 日ぶんの行と施策の一覧をそのまま返す。割り算は読む側（scripts/counts-report.mjs）でする
create or replace function staff_counts(p_token text, p_days int default 28) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_to   date := (now() at time zone 'Asia/Tokyo')::date;
  v_from date := v_to - (greatest(1, least(coalesce(p_days, 28), 366)) - 1);
begin
  perform toi_staff_device(p_token);
  return jsonb_build_object('from', v_from, 'to', v_to,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'event', event, 'side', side, 'src', src, 'arm', arm, 'n', n) order by day, event, side, src, arm)
                        from next_counts where day between v_from and v_to), '[]'::jsonb),
    'experiments', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'arms', to_jsonb(arms), 'active', active, 'started', started, 'ends', ends) order by id)
                        from next_experiments), '[]'::jsonb));
end;
$$;

revoke execute on function toi_next_count_events() from public, anon, authenticated;
revoke execute on function next_count(text, text, text, text), next_experiments_on(), staff_counts(text, int), staff_experiment(text, text, text[], boolean, date) from public;
grant execute on function next_count(text, text, text, text), next_experiments_on(), staff_counts(text, int), staff_experiment(text, text, text[], boolean, date) to anon, authenticated;
