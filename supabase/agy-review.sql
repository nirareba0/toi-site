-- 載せる前の確かめを、人の1件ずつの承認から「決まり → Agy → 止めたものだけ人」の3段にする DB の側（2026-11-22）
-- 設計: AIOS core/projects/toi-corner/specs/agy-review-design-20261114.md（§6 の 2。本人の決めは乙＝ほかの人に見えるのは Agy が通してから）
--
-- 流す順: schema.sql → line-notify.sql → line-sync.sql → web-push.sql → app-standalone.sql → staff-review.sql → このファイル。
-- 何度流しても同じ結果になる。staff-review.sql をあとから流し直しても、ここで足したものは消えない（あちらの関数は上書きしない）。
-- 秘密の値は持たない（見回り役の合言葉は、ハッシュだけを持つ）。
--
-- 3段:
--   ① 決まり   送った瞬間の下読み（staff-review.sql の toi_review_flags・連投）。当たったものは、見回り役が取り出すときに
--              「決まりで保留」の印を付け、Agy には渡さない（人が見る。いまの #staff の一覧にそのまま残る）
--   ② Agy     見回り役（手元 PC。scripts/agy-review）が、合言葉で agy_take → 判定 → agy_decide を繰り返す。
--              できるのは 通す・下げる・分からない（＝読んだ印を付ける）だけ。消す・書き換える・人が決めたものを変える、はできない
--   ③ 人      保留の箱（未承認で、載せない印も無いもの）を、いまの staff_queue・staff_decide で見る。何も変えていない
--
-- 動かし方（push_settings の agy_mode。本人が SQL Editor で変える。既定は shadow）:
--   off     見回り役に何も渡さない（人の承認だけ。Agy を止めたいとき・規約で止められたとき）
--   shadow  Agy は読んで判定を残すが、載せるのは人（設計 §6 の 5「2週間は人と並べて走らせる」）。toi_agy_compare() でずれを見る
--   live    Agy が通したものは、その場で載る（approved = true。いまある引き金が「載りました」などを知らせる）
--   知らない値は shadow として扱う（載せない側に倒す）
--
-- 記録（review_log）: どの投稿を・いつ・だれが（rule／agy／person）・どう決めたか・理由の種類。投稿の本文は写さない。
--   人の決め（staff_decide・Table Editor での変更）は、questions・answers の変化を引き金で拾って残す。
--
-- 書いた本人にだけ先に見える出し方: app_my_review(端末の印)。まだみんなには見えていない自分の問い・答えと、その状態を返す。
--   公開ビュー（public_questions・public_answers）と RLS は変えない。LINE から送った分は端末の印で照合できないので対象外【仮】。
--
-- 見回り役の登録（人は合言葉そのものを扱わない）:
--   1. 見回り役が手元で 64 桁の 16 進の合言葉を作り、Windows の資格情報に入れ、その sha256（16 進）だけを画面に出す
--   2. 本人が SQL Editor で  select toi_agy_register('<sha256>', '家のPC');  を流す
--   外すとき: select * from toi_agy_list();  →  select toi_agy_unregister('<番号>');（'all' で全部）

-- 先に流しておくもの（無ければ止める）
do $$ begin
  if to_regprocedure('public.toi_review_flags(text)') is null or to_regclass('public.staff_devices') is null then
    raise exception 'staff-review.sql を先に流してください（下読み toi_review_flags と、載せない印 rejected_at を使います）';
  end if;
end $$;

insert into push_settings (key, value) values
  ('agy_mode', 'shadow')   -- off / shadow / live（上の説明）。本番に流すときは shadow で始める
on conflict (key) do nothing;

-- ---------------------------------------------------------------- 表（どれも非公開。ブラウザからは関数経由でだけ触る）

-- 見回り役（合言葉はハッシュだけ）。last_seen_at は「最後に動いた時刻」（止まっていないかを見る印）
create table if not exists agy_workers (
  id           uuid primary key default gen_random_uuid(),
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  label        text check (char_length(label) <= 40),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz
);

-- 読んだ印（1投稿1行）。state: rule＝決まりで保留（Agy に渡さない）／taken＝見回り役が取り出した（taken_until まで）／done＝Agy が判定した
create table if not exists review_marks (
  kind        text not null check (kind in ('question', 'answer')),
  target_id   uuid not null,
  state       text not null check (state in ('rule', 'taken', 'done')),
  flags       text[] not null default '{}',     -- 取り出したときの下読み（あとで連投に変わっても揺れないよう、ここで固める）
  verdict     text check (verdict in ('pass', 'hide', 'unsure')),
  reason      text check (reason in ('none', 'personal', 'attack', 'sexual', 'contact', 'ad', 'harm', 'other')),
  taken_until timestamptz,
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  primary key (kind, target_id)
);

-- 記録（本文は写さない）
create table if not exists review_log (
  id         bigint generated always as identity primary key,
  kind       text not null check (kind in ('question', 'answer')),
  target_id  uuid not null,
  actor      text not null check (actor in ('rule', 'agy', 'person')),
  action     text not null check (action in ('hide', 'pass', 'unsure', 'approve', 'reject', 'restore', 'unpublish')),
  reason     text,
  flags      text[],
  mode       text,          -- Agy の判定のときの agy_mode
  created_at timestamptz not null default now()
);
create index if not exists review_log_target on review_log (kind, target_id, created_at);

do $$
declare t text;
begin
  foreach t in array array['agy_workers', 'review_marks', 'review_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- 中で使うもの

-- いまの動かし方。知らない値は shadow（載せない側）
create or replace function toi_agy_mode() returns text
language sql stable security definer set search_path = public as $$
  select case when v in ('off', 'shadow', 'live') then v else 'shadow' end
    from (select coalesce(toi_push_setting('agy_mode'), 'shadow') as v) s;
$$;

-- 合言葉が見回り役のものなら、その行を返す（動いた時刻を記す）。違えば断る
create or replace function toi_agy_worker(p_token text) returns agy_workers
language plpgsql volatile security definer set search_path = public as $$
declare w agy_workers;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then raise exception 'not_agy'; end if;
  update agy_workers set last_seen_at = now() where token_hash = toi_staff_hash(p_token) returning * into w;
  if w.id is null then raise exception 'not_agy'; end if;
  return w;
end;
$$;

-- 人の決めを記録に残す（questions・answers の approved・rejected_at が変わったとき）。
-- agy_decide が載せたときは、そちらで記録を残すので、ここでは残さない（toi.actor = 'agy'）
create or replace function toi_review_log_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_actor  text := coalesce(nullif(current_setting('toi.actor', true), ''), 'person');
  v_action text;
begin
  if v_actor = 'agy' then return null; end if;
  if new.approved and not old.approved then v_action := 'approve';
  elsif old.approved and not new.approved then v_action := 'unpublish';
  elsif new.rejected_at is not null and old.rejected_at is null then v_action := 'reject';
  elsif new.rejected_at is null and old.rejected_at is not null then v_action := 'restore';
  else return null;
  end if;
  insert into review_log (kind, target_id, actor, action)
  values (case tg_table_name when 'questions' then 'question' else 'answer' end, new.id, 'person', v_action);
  return null;
end;
$$;

drop trigger if exists review_log_questions on questions;
create trigger review_log_questions after update of approved, rejected_at on questions
  for each row execute function toi_review_log_change();
drop trigger if exists review_log_answers on answers;
create trigger review_log_answers after update of approved, rejected_at on answers
  for each row execute function toi_review_log_change();

-- 保留の箱の中で、まだだれも読んでいないもの（未承認・載せない印なし・読んだ印なし）に、決まりの下読みを当てる。
-- 当たったものは「決まりで保留」の印と記録を付ける（Agy に渡さない）。付けた数を返す
create or replace function toi_review_rule_pass() returns int
language plpgsql volatile security definer set search_path = public as $$
declare v_n int;
begin
  with c as (
    select 'question'::text as kind, q.id,
           toi_review_flags(q.body || ' ' || coalesce(q.nickname, ''))
           || case when toi_review_burst(q.client_hash, q.created_at) then array['burst'] else '{}'::text[] end as flags
      from questions q
     where not q.approved and q.rejected_at is null
       and not exists (select 1 from review_marks m where m.kind = 'question' and m.target_id = q.id)
    union all
    select 'answer', a.id,
           toi_review_flags(a.body)
           || case when toi_review_burst(a.client_hash, a.created_at) then array['burst'] else '{}'::text[] end
      from answers a
     where not a.approved and a.rejected_at is null
       and not exists (select 1 from review_marks m where m.kind = 'answer' and m.target_id = a.id)
  ), ins as (
    insert into review_marks (kind, target_id, state, flags, decided_at)
    select kind, id, 'rule', flags, now() from c where cardinality(flags) > 0
    on conflict (kind, target_id) do nothing
    returning kind, target_id, flags
  )
  insert into review_log (kind, target_id, actor, action, flags)
  select kind, target_id, 'rule', 'hide', flags from ins;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------- 見回り役が呼ぶ（合言葉が要る。anon の鍵で呼ぶ）

-- 未読を取る（古い順・1回に1〜50件）。取り出したものは10分のあいだ、ほかの見回り役には渡さない（落ちたら10分後にまた出る）。
-- 返すのは本文と、返事なら問いの本文だけ（ニックネーム・端末の印・LINE の ID は返さない）。
-- kind は判定役（judge.mjs）の言葉: question／answer（中高生の答え）／adult（大人の返事。立場が中高生でないもの）
create or replace function agy_take(p_token text, p_limit int default 10) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_mode  text;
  v_limit int := least(greatest(coalesce(p_limit, 10), 1), 50);
  v_items jsonb;
begin
  perform toi_agy_worker(p_token);
  v_mode := toi_agy_mode();
  if v_mode = 'off' then
    return jsonb_build_object('mode', v_mode, 'items', '[]'::jsonb);
  end if;
  perform toi_review_rule_pass();

  with cand as (
    select x.kind, x.id, x.created_at from (
      select 'question'::text as kind, q.id, q.created_at from questions q where not q.approved and q.rejected_at is null
      union all
      select 'answer', a.id, a.created_at from answers a where not a.approved and a.rejected_at is null
    ) x
    left join review_marks m on m.kind = x.kind and m.target_id = x.id
    where m.target_id is null or (m.state = 'taken' and m.taken_until < now())
    order by x.created_at, x.id
    limit v_limit
  ), took as (
    insert into review_marks (kind, target_id, state, taken_until)
    select kind, id, 'taken', now() + interval '10 minutes' from cand
    on conflict (kind, target_id) do update set taken_until = excluded.taken_until
      where review_marks.state = 'taken' and review_marks.taken_until < now()
    returning kind, target_id
  )
  select coalesce(jsonb_agg(item order by created_at, id), '[]'::jsonb) into v_items from (
    select q.created_at, q.id, jsonb_build_object('kind', 'question', 'id', q.id, 'body', q.body, 'created_at', q.created_at) as item
      from took t join questions q on t.kind = 'question' and q.id = t.target_id
    union all
    select a.created_at, a.id, jsonb_build_object(
             'kind', case when a.role_id = 'teen' then 'answer' else 'adult' end,
             'id', a.id, 'body', a.body, 'question', q.body, 'created_at', a.created_at)
      from took t join answers a on t.kind = 'answer' and a.id = t.target_id
      join questions q on q.id = a.question_id
  ) s;
  return jsonb_build_object('mode', v_mode, 'items', v_items);
end;
$$;

-- 判定を書き戻す（＝読んだ印）。verdict: pass／hide／unsure、reason: none（pass のとき）／personal／attack／sexual／contact／ad／harm／other。
-- 効くのは、いま自分が取り出している（taken）ものだけ。決まりで保留にしたもの・判定済みのもの・取り出していないものは何も変えない。
-- pass と理由が食い違う（pass なのに理由がある・hide なのに none）は、形の崩れとして unsure に倒す。
-- 判定は、人が先に決めていても記録に残す（並べて走らせたときに比べるため）。載せるのは live のときだけ、まだ保留の箱にあるものだけ。
create or replace function agy_decide(p_token text, p_kind text, p_id uuid, p_verdict text, p_reason text default 'none') returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_kind    text;
  v_verdict text := coalesce(p_verdict, '');
  v_reason  text := coalesce(p_reason, '');
  v_mode    text;
  m         review_marks;
  v_pending boolean;
  v_flags   text[];
  v_n       int := 0;
begin
  perform toi_agy_worker(p_token);
  v_kind := case coalesce(p_kind, '') when 'question' then 'question' when 'answer' then 'answer' when 'adult' then 'answer' end;
  if v_kind is null then raise exception 'bad_kind'; end if;
  if v_verdict not in ('pass', 'hide', 'unsure') then raise exception 'bad_verdict'; end if;
  if v_reason not in ('none', 'personal', 'attack', 'sexual', 'contact', 'ad', 'harm', 'other') then raise exception 'bad_reason'; end if;
  if v_verdict <> 'unsure' and ((v_verdict = 'pass') <> (v_reason = 'none')) then
    v_verdict := 'unsure'; v_reason := 'other';
  elsif v_verdict = 'unsure' and v_reason = 'none' then
    v_reason := 'other';
  end if;
  v_mode := toi_agy_mode();

  select * into m from review_marks where kind = v_kind and target_id = p_id for update;
  if m.target_id is null or m.state <> 'taken' then
    return jsonb_build_object('ok', true, 'changed', false, 'published', false,
      'why', case when m.target_id is null then 'not_taken' else m.state end);
  end if;

  update review_marks set state = 'done', verdict = v_verdict, reason = v_reason, decided_at = now(), taken_until = null
   where kind = v_kind and target_id = p_id;
  insert into review_log (kind, target_id, actor, action, reason, mode)
  values (v_kind, p_id, 'agy', v_verdict, v_reason, v_mode);

  if v_kind = 'question' then
    select not approved and rejected_at is null, toi_review_flags(body || ' ' || coalesce(nickname, ''))
      into v_pending, v_flags from questions where id = p_id;
  else
    select not approved and rejected_at is null, toi_review_flags(body) into v_pending, v_flags from answers where id = p_id;
  end if;
  -- 載せる直前にも決まりを当て直す（agy_take の「決まりを当てる」と「取り出す」の間に入った投稿が、決まりを通らずに取り出されることがあるため）。
  -- 当たれば載せない（判定の記録は残す。人の一覧にそのまま残る）
  if cardinality(coalesce(v_flags, '{}')) > 0 then
    update review_marks set flags = v_flags where kind = v_kind and target_id = p_id;
  end if;

  if v_verdict = 'pass' and v_mode = 'live' and coalesce(v_pending, false) and cardinality(coalesce(v_flags, '{}')) = 0 then
    perform set_config('toi.actor', 'agy', true);
    if v_kind = 'question' then
      update questions set approved = true, approved_at = now() where id = p_id and not approved and rejected_at is null;
    else
      update answers set approved = true, approved_at = now() where id = p_id and not approved and rejected_at is null;
    end if;
    get diagnostics v_n = row_count;
    perform set_config('toi.actor', '', true);
  end if;

  return jsonb_build_object('ok', true, 'changed', true, 'verdict', v_verdict, 'reason', v_reason,
    'mode', v_mode, 'published', v_n > 0, 'decided_by_person', not coalesce(v_pending, false),
    'flags', to_jsonb(coalesce(v_flags, '{}')));
end;
$$;

-- ---------------------------------------------------------------- 書いた本人にだけ先に見える出し方（ブラウザ・アプリから）

-- まだみんなには見えていない、この端末（と引き継ぎで結んだ印）の問いと答え。p_question_id を渡すと、その問いのぶんだけ。
-- status: checking＝確かめ中（決まりで保留・Agy が読む前・分からない・並べて走らせている間の通す、も含む）
--         held＝Agy が下げた（reason に理由の種類。画面は書き直しの案内を出す）
--         not_published＝人が「載せない」にした
-- 載ったもの（approved）は返さない（公開ビューにある）。本文は本人のものなので返す
create or replace function app_my_review(p_client_hash text, p_question_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_mine text[];
begin
  if not toi_push_hash_ok(p_client_hash) then raise exception 'bad_client_hash'; end if;
  v_mine := toi_app_hashes(p_client_hash);
  return coalesce((
    select jsonb_agg(x.item order by x.created_at desc, x.id) from (
      select q.created_at, q.id, jsonb_build_object(
               'kind', 'question', 'id', q.id, 'question_id', q.id, 'body', q.body, 'created_at', q.created_at,
               'status', case when q.rejected_at is not null then 'not_published' when m.state = 'done' and m.verdict = 'hide' then 'held' else 'checking' end,
               'reason', case when q.rejected_at is null and m.state = 'done' and m.verdict = 'hide' then m.reason end) as item
        from questions q
        left join review_marks m on m.kind = 'question' and m.target_id = q.id
       where not q.approved and q.client_hash = any(v_mine)
         and (p_question_id is null or q.id = p_question_id)
      union all
      select a.created_at, a.id, jsonb_build_object(
               'kind', 'answer', 'id', a.id, 'question_id', a.question_id, 'note_id', n.id, 'body', a.body, 'created_at', a.created_at,
               'status', case when a.rejected_at is not null then 'not_published' when m.state = 'done' and m.verdict = 'hide' then 'held' else 'checking' end,
               'reason', case when a.rejected_at is null and m.state = 'done' and m.verdict = 'hide' then m.reason end)
        from app_notes n
        join answers a on a.id = n.answer_id
        left join review_marks m on m.kind = 'answer' and m.target_id = a.id
       where n.client_hash = any(v_mine) and not a.approved
         and (p_question_id is null or a.question_id = p_question_id)
      order by 1 desc
      limit 200
    ) x), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------- 本人が SQL Editor で流す（ブラウザからは呼べない）

-- 見回り役を登録する。渡すのは合言葉の sha256（16 進 64 桁）。合言葉そのものは渡さない
create or replace function toi_agy_register(p_token_hash text, p_label text default null) returns text
language plpgsql volatile security definer set search_path = public as $$
declare w agy_workers;
begin
  if coalesce(p_token_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception '見回り役が出した sha256（16 進 64 桁・小文字）を入れてください';
  end if;
  if (select count(*) from agy_workers) >= 3 then
    raise exception '見回り役は3つまでです。select * from toi_agy_list(); で古いものを確かめて外してください';
  end if;
  insert into agy_workers (token_hash, label) values (p_token_hash, nullif(btrim(coalesce(p_label, '')), ''))
  on conflict (token_hash) do update set label = coalesce(excluded.label, agy_workers.label)
  returning * into w;
  return format('見回り役を登録しました（番号 %s）。いまの動かし方は %s。外すときは select toi_agy_unregister(''%s'');',
    left(w.id::text, 8), toi_agy_mode(), left(w.id::text, 8));
end;
$$;

-- 見回り役の一覧（合言葉は出さない）。last_seen_at が古ければ、見回りが止まっている
create or replace function toi_agy_list()
returns table (number text, label text, created_at timestamptz, last_seen_at timestamptz)
language sql stable security definer set search_path = public as $$
  select left(w.id::text, 8), w.label, w.created_at, w.last_seen_at from agy_workers w order by w.created_at;
$$;

-- 外す（番号の先頭4文字以上。'all' で全部）。外した数を返す
create or replace function toi_agy_unregister(p_which text) returns int
language plpgsql volatile security definer set search_path = public as $$
declare v_n int;
begin
  if p_which = 'all' then
    delete from agy_workers;
  elsif coalesce(p_which, '') ~ '^[0-9a-f-]{4,36}$' then
    delete from agy_workers where id::text like p_which || '%';
  else
    raise exception '番号（toi_agy_list の number）か ''all'' を入れてください';
  end if;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- 並べて走らせた間の、Agy の判定と人の決めの比べ（p_since から。本文は出さない。必要なら id で引く）。
-- agree: Agy が通す × 人が載せる、Agy が下げる × 人が載せない、で true。逆なら false。人がまだ・Agy が分からない、は null
create or replace function toi_agy_compare(p_since timestamptz default now() - interval '14 days')
returns table (kind text, target_id uuid, agy_verdict text, agy_reason text, agy_at timestamptz, person_action text, person_at timestamptz, agree boolean)
language sql stable security definer set search_path = public as $$
  select m.kind, m.target_id, m.verdict, m.reason, m.decided_at, p.action, p.created_at,
         case when p.action is null or m.verdict = 'unsure' then null
              when m.verdict = 'pass' then p.action = 'approve'
              else p.action = 'reject' end
    from review_marks m
    left join lateral (
      select l.action, l.created_at from review_log l
       where l.kind = m.kind and l.target_id = m.target_id and l.actor = 'person' and l.action in ('approve', 'reject')
       order by l.created_at desc, l.id desc limit 1) p on true
   where m.state = 'done' and m.decided_at >= p_since
   order by m.decided_at;
$$;

-- ---------------------------------------------------------------- 権限

revoke execute on function toi_agy_mode(), toi_agy_worker(text), toi_review_log_change(), toi_review_rule_pass(),
  toi_agy_register(text, text), toi_agy_list(), toi_agy_unregister(text), toi_agy_compare(timestamptz)
  from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke execute on function toi_agy_register(text, text), toi_agy_list(), toi_agy_unregister(text), toi_agy_compare(timestamptz)
      from service_role;
  end if;
end $$;
revoke execute on function agy_take(text, int), agy_decide(text, text, uuid, text, text), app_my_review(text, uuid) from public;
grant execute on function agy_take(text, int), agy_decide(text, text, uuid, text, text), app_my_review(text, uuid) to anon, authenticated;
