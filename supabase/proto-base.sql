-- 試作（nandepost-letters）を土台にした次の版のための DB（2026-11-29 本人「ベース試作で作るようにして」）
-- いまの本番の関数は書き換えない。足すだけ（例外は toi_review_pending の1つ。下の「Agy に」）。新しい画面（web/next/）は、ここの関数（next_*）だけを呼ぶ。
--
-- 足すもの:
--   問いに「気持ち」と「読み物に載せてもいい」・載せない理由（questions.feel / consent / reject_reason）
--   大人として書く返事（立場「地域の大人」= role_id 'adult'）と、載せない理由・書き直し（answers.reject_reason）
--   問いを書いた子だけが送れるお礼の絵（answer_thanks。1つの返事に1回。だれのお礼かは大人に出さない）
--   運営が「載せない」を押してから理由を選ぶ（staff_reason）
--   知らせ: 大人の返事が載った → 'published'、お礼が届いた → 'reaction'（どちらも今ある種類。sw.js・送る関数は変えない）
--
--   載せる前の確かめを Agy に（agy-review.sql とのつなぎ。2026-11-30 本人「agyの判定を回すように設計して運営が見なくてもあげられるようにして」）:
--     Agy が下げた返事・問いは、書いた本人の画面に理由が出て（agy_mode が live のときだけ）、大人は同じ関数で書き直せる。
--     書き直したら読んだ印を消し、Agy がもう一度読む（読む前の文のまま載ることは無い）。
--     運営への「承認待ち」の数（toi_review_pending）を、live のときは Agy が止めたもの・決まりで保留・6時間読まれていないものだけにする
--     ← staff-review.sql の関数をここで上書きする（唯一の上書き）。staff-review.sql を流し直したら、このファイルも流し直す
--
-- 守ること（本番と同じ）:
--   返事も問いも approved = false で入る。載せるのは staff_decide と、live のときの agy_decide（決まりに当たらず Agy が通したもの）だけ
--   相談先が要る言葉（toi_line_is_sos）を含む問いは、残さずに断る（画面は相談先を出す）。判定は DB の1か所
--   名前・メール・LINE の ID は取らない。端末は client_hash（web-push.sql と同じ決まり）
--   大人と中高生を個別につながない（返事は問いの下に並ぶだけ。お礼はどの返事へのものか大人に出さない）
--
-- 流す順: schema.sql → line-notify.sql → line-sync.sql → web-push.sql → app-standalone.sql → staff-review.sql → agy-review.sql → このファイル。
-- 何度流しても同じ結果になる。秘密の値は持たない。

do $$ begin
  if to_regproc('public.toi_line_is_sos') is null then raise exception 'line-sync.sql を先に流してください'; end if;
  if to_regproc('public.toi_app_hashes') is null then raise exception 'app-standalone.sql を先に流してください'; end if;
  if to_regproc('public.staff_decide') is null then raise exception 'staff-review.sql を先に流してください'; end if;
  if to_regclass('public.review_marks') is null then raise exception 'agy-review.sql を先に流してください'; end if;
end $$;

-- ---------------------------------------------------------------- 列・立場・表

alter table questions add column if not exists feel text;
alter table questions add column if not exists consent boolean not null default false;
alter table questions add column if not exists reject_reason text;
alter table answers   add column if not exists reject_reason text;
do $$ begin
  alter table questions add constraint questions_feel_ok check (feel is null or feel in ('iraira','kanashii','moyamoya','fuan','tsukare','nande'));
exception when duplicate_object then null; end $$;
-- ブラウザ（anon）には渡さない（schema.sql は列ごとに渡しているので、足した列は読めない）

insert into responder_roles (id, label, sort_order) values ('adult', '地域の大人', 50)
on conflict (id) do update set label = excluded.label;

-- お礼（問いを書いた子 → 返事）。1つの返事に1回。非公開
create table if not exists answer_thanks (
  answer_id  uuid primary key references answers(id) on delete cascade,
  sticker    text not null check (sticker in ('sakura','momo','budou','fuji','hoshi','ocha')),
  created_at timestamptz not null default now()
);
alter table answer_thanks enable row level security;
revoke all on answer_thanks from anon, authenticated;

-- 載せない理由（運営が選ぶ。画面の文は web/next 側で持つ）
create or replace function toi_next_reason_ok(p_kind text, p_reason text) returns boolean
language sql immutable as $$
  select case p_kind
    when 'question' then p_reason in ('personal', 'topic', 'support')
    when 'answer'   then p_reason in ('contact', 'push', 'identify')
    else false end;
$$;

-- 回数の上限（app_rate は種類が決まっているので、次の版の分は別の表に数える。app-standalone.sql は書き換えない）
--   ask    … 1つの端末で1日に5、全体で1日に300
--   reply  … 1つの端末で1日に10、全体で1日に300
--   thanks … 1つの端末で1時間に30
create table if not exists next_rate (
  id          bigint generated always as identity primary key,
  client_hash text not null,
  action      text not null check (action in ('ask', 'reply', 'thanks')),
  created_at  timestamptz not null default now()
);
create index if not exists next_rate_idx on next_rate (action, created_at);
alter table next_rate enable row level security;
revoke all on next_rate from anon, authenticated;

create or replace function toi_next_rate_log(p_hash text, p_action text) returns void
language sql volatile security definer set search_path = public as $$
  delete from next_rate where created_at < now() - interval '2 days';
  insert into next_rate (client_hash, action) values (p_hash, p_action);
$$;

create or replace function toi_next_rate_ok(p_hash text, p_action text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v_mine_hour int; v_mine_day int; v_all_day int;
begin
  select count(*) filter (where created_at > now() - interval '1 hour'), count(*) into v_mine_hour, v_mine_day
    from next_rate where client_hash = p_hash and action = p_action and created_at > now() - interval '1 day';
  select count(*) into v_all_day from next_rate where action = p_action and created_at > now() - interval '1 day';
  return case p_action
    when 'ask'    then v_mine_day < 5  and v_all_day < 300
    when 'reply'  then v_mine_day < 10 and v_all_day < 300
    when 'thanks' then v_mine_hour < 30
    else false end;
end;
$$;

create or replace function toi_next_contact(p_text text) returns boolean
language sql stable security definer set search_path = public as $$
  select 'contact' = any(toi_review_flags(p_text));
$$;

-- ---------------------------------------------------------------- 読む（だれでも）

-- 載っている問いの一覧。端末から見て「自分の問い」「もう返事を書いた」も付ける
create or replace function next_questions(p_client_hash text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_hashes text[] := case when toi_push_hash_ok(p_client_hash) then toi_app_hashes(p_client_hash) else '{}' end;
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', q.id, 'body', q.body, 'feel', q.feel, 'theme_label', t.label, 'credit', q.credit, 'source', q.source,
      'created_at', q.created_at,
      'answer_count', (select count(*) from answers a where a.question_id = q.id and a.approved),
      'has_asker', toi_push_hash_ok(q.client_hash),                    -- 問いを書いた子がいる（借りた問い・紙の問いは false）
      'mine', coalesce(q.client_hash = any(v_hashes), false),
      'replied', exists (select 1 from answers a where a.question_id = q.id and a.client_hash = any(v_hashes)),
      'answers', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'body', a.body, 'role', coalesce(r.label, '匿名'), 'created_at', a.created_at)
                                  order by a.created_at)
                             from answers a left join responder_roles r on r.id = a.role_id
                            where a.question_id = q.id and a.approved), '[]'::jsonb)
    ) order by q.created_at desc)
    from (select * from questions where approved order by created_at desc limit 300) q left join themes t on t.id = q.theme_id), '[]'::jsonb);
end;
$$;

-- 問い1つと、載っている返事
create or replace function next_question(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', q.id, 'body', q.body, 'feel', q.feel, 'credit', q.credit, 'created_at', q.created_at,
    'answers', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'body', a.body, 'role', coalesce(r.label, '匿名'), 'created_at', a.created_at)
                                order by a.created_at)
                           from answers a left join responder_roles r on r.id = a.role_id
                          where a.question_id = q.id and a.approved), '[]'::jsonb))
    from questions q where q.id = p_id and q.approved;
$$;

-- ---------------------------------------------------------------- 書く

-- 中高生が問いを大人に届ける。相談先の言葉は残さずに断る。連絡先らしきものも断る
create or replace function next_ask(p_client_hash text, p_body text, p_feel text default null, p_consent boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_body text := btrim(coalesce(p_body, '')); v_id uuid;
begin
  if not toi_push_hash_ok(p_client_hash) then raise exception 'bad_hash'; end if;
  if char_length(v_body) < 4 or char_length(v_body) > 80 then return jsonb_build_object('ok', false, 'reason', 'length'); end if;
  if toi_line_is_sos(v_body) then return jsonb_build_object('ok', false, 'reason', 'sos'); end if;   -- 残さない
  if toi_next_contact(v_body) then return jsonb_build_object('ok', false, 'reason', 'contact'); end if;
  if p_feel is not null and p_feel not in ('iraira','kanashii','moyamoya','fuan','tsukare','nande') then raise exception 'bad_feel'; end if;
  if not toi_next_rate_ok(p_client_hash, 'ask') then return jsonb_build_object('ok', false, 'reason', 'rate'); end if;
  insert into questions (body, feel, consent, client_hash, source, approved)
  values (v_body, p_feel, coalesce(p_consent, false), p_client_hash, 'web', false) returning id into v_id;
  perform toi_next_rate_log(p_client_hash, 'ask');
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- 大人が返事を書く（立場「地域の大人」）。1つの問いに1つの端末から1回。載せないになった返事は、同じ関数で書き直せる
create or replace function next_reply(p_client_hash text, p_question_id uuid, p_body text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_body text := btrim(coalesce(p_body, '')); v_hashes text[]; v_old answers; v_id uuid;
begin
  if not toi_push_hash_ok(p_client_hash) then raise exception 'bad_hash'; end if;
  v_hashes := toi_app_hashes(p_client_hash);
  if char_length(v_body) < 10 or char_length(v_body) > 400 then return jsonb_build_object('ok', false, 'reason', 'length'); end if;
  if toi_line_is_sos(v_body) then return jsonb_build_object('ok', false, 'reason', 'sos'); end if;   -- 残さない（app_answer と同じ）
  if toi_next_contact(v_body) then return jsonb_build_object('ok', false, 'reason', 'contact'); end if;
  if not exists (select 1 from questions where id = p_question_id and approved) then return jsonb_build_object('ok', false, 'reason', 'no_question'); end if;
  if exists (select 1 from questions where id = p_question_id and client_hash = any(v_hashes)) then
    return jsonb_build_object('ok', false, 'reason', 'own_question');
  end if;
  select * into v_old from answers where question_id = p_question_id and client_hash = any(v_hashes) order by created_at desc limit 1;
  if found then
    -- 書き直せるのは、運営が「載せない」にしたもの・Agy が下げたもの（live のとき）だけ
    if v_old.approved or (v_old.rejected_at is null and toi_next_agy_hidden('answer', v_old.id) is null) then
      return jsonb_build_object('ok', false, 'reason', 'already');
    end if;
    -- 記録の引き金（agy-review.sql）は、ここでは黙らせる（運営の「取り消し」と取りちがえないよう、下で「書いた人が書き直した」と残す）
    perform set_config('toi.actor', 'agy', true);
    update answers set body = v_body, rejected_at = null, reject_reason = null, created_at = now() where id = v_old.id;
    perform set_config('toi.actor', '', true);
    -- 読んだ印を消す: Agy がもう一度、新しい文を読む。取り出し中の古い判定が書き戻されても、印が無いので何も変わらない
    delete from review_marks where kind = 'answer' and target_id = v_old.id;
    insert into review_log (kind, target_id, actor, action) values ('answer', v_old.id, 'author', 'revise');
    -- Agy に3回下げられたあとの書き直しは、Agy に渡さず運営へ（言い回しを変えて通るまで試し続ける道を塞ぐ）
    if (select count(*) from review_log where kind = 'answer' and target_id = v_old.id and actor = 'agy' and action = 'hide') >= 3 then
      insert into review_marks (kind, target_id, state, flags, decided_at) values ('answer', v_old.id, 'rule', array['retries'], now());
      insert into review_log (kind, target_id, actor, action, flags) values ('answer', v_old.id, 'rule', 'hide', array['retries']);
    end if;
    return jsonb_build_object('ok', true, 'id', v_old.id, 'revised', true);
  end if;
  if not toi_next_rate_ok(p_client_hash, 'reply') then return jsonb_build_object('ok', false, 'reason', 'rate'); end if;
  insert into answers (question_id, body, role_id, client_hash, approved)
  values (p_question_id, v_body, 'adult', p_client_hash, false) returning id into v_id;
  perform toi_next_rate_log(p_client_hash, 'reply');
  return jsonb_build_object('ok', true, 'id', v_id, 'revised', false);
end;
$$;

-- 問いを書いた子が、届いた返事にお礼の絵を送る（番号で結んだアプリからも送れる）
create or replace function next_thank(p_client_hash text, p_answer_id uuid, p_sticker text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_author text; v_n int;
begin
  if not toi_push_hash_ok(p_client_hash) then raise exception 'bad_hash'; end if;
  select a.client_hash into v_author
    from answers a join questions q on q.id = a.question_id
   where a.id = p_answer_id and a.approved and q.approved and q.client_hash = any(toi_app_hashes(p_client_hash));
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_asker'); end if;
  if not toi_push_hash_ok(v_author) then return jsonb_build_object('ok', false, 'reason', 'no_author'); end if;
  if not toi_next_rate_ok(p_client_hash, 'thanks') then return jsonb_build_object('ok', false, 'reason', 'rate'); end if;
  insert into answer_thanks (answer_id, sticker) values (p_answer_id, p_sticker) on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    perform toi_next_rate_log(p_client_hash, 'thanks');
    if toi_push_hash_ok(v_author) then perform toi_app_push(v_author, 'reaction'); end if;
  end if;
  return jsonb_build_object('ok', true, 'new', v_n > 0);
end;
$$;

-- この端末の「自分の問い」「自分の返事」「届いたお礼」。お礼はどの返事へのものか出さない（まとめて届く）
create or replace function next_mine(p_client_hash text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_hashes text[];
begin
  if not toi_push_hash_ok(p_client_hash) then raise exception 'bad_hash'; end if;
  v_hashes := toi_app_hashes(p_client_hash);
  return jsonb_build_object(
    'questions', coalesce((select jsonb_agg(jsonb_build_object(
        'id', q.id, 'body', q.body, 'feel', q.feel, 'created_at', q.created_at,
        'status', case when q.approved then 'live' when q.rejected_at is not null or toi_next_agy_hidden('question', q.id) is not null then 'held' else 'pending' end,
        'reason', case when q.approved then null when q.rejected_at is not null then q.reject_reason else toi_next_agy_hidden('question', q.id) end,
        'answers', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'body', a.body, 'role', coalesce(r.label, '匿名'), 'created_at', a.created_at,
                                                    'thanked', (select t.sticker from answer_thanks t where t.answer_id = a.id),
                                                    'thankable', toi_push_hash_ok(a.client_hash))
                                  order by a.created_at)
                             from answers a left join responder_roles r on r.id = a.role_id
                            where a.question_id = q.id and a.approved and q.approved), '[]'::jsonb)
      ) order by q.created_at desc) from questions q where q.client_hash = any(v_hashes)), '[]'::jsonb),
    'replies', coalesce((select jsonb_agg(jsonb_build_object(
        'id', a.id, 'question_id', a.question_id, 'question_body', q.body, 'body', a.body, 'created_at', a.created_at,
        'status', case when a.approved then 'live' when a.rejected_at is not null or toi_next_agy_hidden('answer', a.id) is not null then 'held' else 'pending' end,
        'reason', case when a.approved then null when a.rejected_at is not null then a.reject_reason else toi_next_agy_hidden('answer', a.id) end
      ) order by a.created_at desc) from answers a join questions q on q.id = a.question_id
       where a.client_hash = any(v_hashes) and a.role_id = 'adult'), '[]'::jsonb),
    'thanks', coalesce((select jsonb_agg(jsonb_build_object('sticker', t.sticker, 'created_at', t.created_at) order by t.created_at)
       from answer_thanks t join answers a on a.id = t.answer_id where a.client_hash = any(v_hashes)), '[]'::jsonb));
end;
$$;

-- 大人が「心配な書きこみかも」を運営に知らせる（問いを書いた子が危ないかもしれない、など）。運営だけが読む
create table if not exists question_reports (
  id          bigint generated always as identity primary key,
  question_id uuid not null references questions(id) on delete cascade,
  body        text check (char_length(body) <= 200),
  client_hash text not null,
  created_at  timestamptz not null default now(),
  done_at     timestamptz
);
alter table question_reports enable row level security;
revoke all on question_reports from anon, authenticated;

create or replace function next_report(p_client_hash text, p_question_id uuid, p_body text default null) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  if not toi_push_hash_ok(p_client_hash) then raise exception 'bad_hash'; end if;
  if not exists (select 1 from questions where id = p_question_id and approved) then return jsonb_build_object('ok', false, 'reason', 'no_question'); end if;
  if (select count(*) from question_reports where client_hash = p_client_hash and created_at > now() - interval '1 day') >= 10 then
    return jsonb_build_object('ok', false, 'reason', 'rate');
  end if;
  insert into question_reports (question_id, body, client_hash) values (p_question_id, left(nullif(btrim(coalesce(p_body, '')), ''), 200), p_client_hash);
  return jsonb_build_object('ok', true);
end;
$$;

-- 運営: まだ見ていない知らせ
create or replace function staff_reports(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  perform toi_staff_device(p_token);
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'question_id', r.question_id, 'question_body', q.body, 'body', r.body, 'created_at', r.created_at)
                    order by r.created_at)
                     from question_reports r join questions q on q.id = r.question_id where r.done_at is null), '[]'::jsonb);
end;
$$;

create or replace function staff_report_done(p_token text, p_id bigint) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  perform toi_staff_device(p_token);
  update question_reports set done_at = now() where id = p_id and done_at is null;
  return jsonb_build_object('ok', found);
end;
$$;

-- ---------------------------------------------------------------- 運営: 載せないの理由

-- 「載せない」を押したあとに理由を選ぶ（staff_decide で reject したもの、まだ載っていないものだけ）
create or replace function staff_reason(p_token text, p_kind text, p_id uuid, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_n int;
begin
  perform toi_staff_device(p_token);
  if not toi_next_reason_ok(p_kind, p_reason) then raise exception 'bad_reason'; end if;
  if p_kind = 'question' then
    update questions set reject_reason = p_reason where id = p_id and not approved and rejected_at is not null;
  else
    update answers set reject_reason = p_reason where id = p_id and not approved and rejected_at is not null;
  end if;
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', v_n > 0);
end;
$$;

create or replace function staff_unreasoned(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  perform toi_staff_device(p_token);
  return coalesce((select jsonb_agg(x.item order by x.at desc) from (
      select q.rejected_at as at, jsonb_build_object('kind', 'question', 'id', q.id, 'body', q.body, 'rejected_at', q.rejected_at) as item
        from questions q where not q.approved and q.rejected_at > now() - interval '14 days' and q.reject_reason is null and q.source = 'web'
      union all
      select a.rejected_at, jsonb_build_object('kind', 'answer', 'id', a.id, 'body', a.body, 'rejected_at', a.rejected_at)
        from answers a where not a.approved and a.rejected_at > now() - interval '14 days' and a.reject_reason is null and a.role_id = 'adult'
      limit 50) x), '[]'::jsonb);
end;
$$;

-- 載せたら理由を消す（取り消し→載せる、のときに古い理由を残さない）
create or replace function toi_next_clear_reason() returns trigger
language plpgsql as $$
begin
  if new.approved then new.reject_reason := null; end if;
  if new.rejected_at is null and old.rejected_at is not null then new.reject_reason := null; end if;
  return new;
end;
$$;
drop trigger if exists next_clear_reason_q on questions;
create trigger next_clear_reason_q before update on questions for each row execute function toi_next_clear_reason();
drop trigger if exists next_clear_reason_a on answers;
create trigger next_clear_reason_a before update on answers for each row execute function toi_next_clear_reason();

-- ---------------------------------------------------------------- 知らせ: 大人の返事が載った（'published'）

create or replace function toi_next_on_adult_published() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.approved and not coalesce(old.approved, false) and new.role_id = 'adult' and toi_push_hash_ok(new.client_hash) then
    perform toi_app_push(new.client_hash, 'published');
  end if;
  return null;
end;
$$;
drop trigger if exists next_adult_published on answers;
create trigger next_adult_published after update of approved on answers for each row execute function toi_next_on_adult_published();

-- ---------------------------------------------------------------- 載せる前の確かめ（Agy）とのつなぎ

-- 記録に「書いた人が書き直した」を足す（agy-review.sql の表の決まりを広げる。流し直しても同じ）
alter table review_log drop constraint if exists review_log_actor_check;
alter table review_log add constraint review_log_actor_check check (actor in ('rule', 'agy', 'person', 'author'));
alter table review_log drop constraint if exists review_log_action_check;
alter table review_log add constraint review_log_action_check
  check (action in ('hide', 'pass', 'unsure', 'approve', 'reject', 'restore', 'unpublish', 'revise'));

-- Agy が下げて、まだ保留の箱にあるなら理由の印（'agy:personal' など）。live のときだけ（shadow では、載せるかを決めるのは人なので出さない）
create or replace function toi_next_agy_hidden(p_kind text, p_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select 'agy:' || m.reason
    from review_marks m
   where toi_agy_mode() = 'live' and m.kind = p_kind and m.target_id = p_id
     and m.state = 'done' and m.verdict = 'hide'
     and case p_kind
           when 'question' then exists (select 1 from questions q where q.id = p_id and not q.approved and q.rejected_at is null)
           else exists (select 1 from answers a where a.id = p_id and not a.approved and a.rejected_at is null) end;
$$;

-- 運営への「承認待ち」の数（staff-review.sql の上書き）。
-- live: Agy が読んで止めたもの（下げる・分からない・決まりに当たった・通したのに載らなかった）と、6時間だれも読んでいないもの（見回りが止まっている）だけ。
--       Agy が通して載ったもの・これから読むものでは、運営に知らせない（朝夜の知らせ・#staff の数がこれを使う）
-- off／shadow: いままでどおり、載っていないもの全部
create or replace function toi_review_pending() returns int
language sql stable security definer set search_path = public as $$
  select case when toi_agy_mode() <> 'live' then
    ((select count(*) from questions where not approved and rejected_at is null)
   + (select count(*) from answers   where not approved and rejected_at is null))::int
  else (select count(*)::int from (
      select 'question'::text as kind, id, created_at from questions where not approved and rejected_at is null
      union all
      select 'answer', id, created_at from answers where not approved and rejected_at is null) x
    left join review_marks m on m.kind = x.kind and m.target_id = x.id
   where m.state in ('rule', 'done')
      or (coalesce(m.state, 'taken') = 'taken' and x.created_at < now() - interval '6 hours'))
  end;
$$;

-- 運営の画面に、Agy の読み（決まりで保留／下げた＋理由／分からない／まだ読んでいない）を出すため。保留の箱にあるものだけ
create or replace function staff_agy_marks(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  perform toi_staff_device(p_token);
  return jsonb_build_object('mode', toi_agy_mode(), 'marks', coalesce((
    select jsonb_agg(jsonb_build_object('kind', m.kind, 'id', m.target_id, 'state', m.state, 'verdict', m.verdict,
                                        'reason', m.reason, 'flags', to_jsonb(m.flags)))
      from review_marks m
     where (m.kind = 'question' and exists (select 1 from questions q where q.id = m.target_id and not q.approved and q.rejected_at is null))
        or (m.kind = 'answer'   and exists (select 1 from answers a   where a.id = m.target_id and not a.approved and a.rejected_at is null))
  ), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------- 権限

revoke all on function toi_next_reason_ok(text, text), toi_next_rate_ok(text, text), toi_next_rate_log(text, text), toi_next_contact(text),
  toi_next_clear_reason(), toi_next_on_adult_published(), toi_next_agy_hidden(text, uuid) from public, anon, authenticated;
revoke execute on function toi_review_pending() from public, anon, authenticated;
grant execute on function next_questions(text), next_question(uuid), next_ask(text, text, text, boolean),
  next_reply(text, uuid, text), next_thank(text, uuid, text), next_mine(text), staff_reason(text, text, uuid, text),
  next_report(text, uuid, text), staff_reports(text), staff_report_done(text, bigint), staff_unreasoned(text),
  staff_agy_marks(text) to anon, authenticated;
