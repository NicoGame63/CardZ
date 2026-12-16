-- Execute once in Supabase SQL Editor before deploying the new UI.
-- Preserve maximum recorded score even if a later device overwrites its save.
create table if not exists public.cardz_high_scores (
  user_id uuid primary key references auth.users(id) on delete cascade,
  score bigint not null check(score >= 0)
);
alter table public.cardz_high_scores enable row level security;
revoke all on public.cardz_high_scores from public, anon, authenticated;
create or replace function public.cardz_score_from_meta(m jsonb) returns bigint
language sql immutable set search_path = pg_catalog as $$
  select case when (m->>'highScore') ~ '^[0-9]{1,15}$' then (m->>'highScore')::bigint else 0 end;
$$;
create or replace function public.cardz_capture_score() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  insert into public.cardz_high_scores(user_id,score) values(new.user_id,public.cardz_score_from_meta(new.meta))
  on conflict(user_id) do update set score=greatest(cardz_high_scores.score,excluded.score);
  return new;
end; $$;
drop trigger if exists cardz_capture_score on public.saves;
create trigger cardz_capture_score after insert or update of meta on public.saves for each row execute function public.cardz_capture_score();
insert into public.cardz_high_scores(user_id,score) select user_id,public.cardz_score_from_meta(meta) from public.saves
on conflict(user_id) do update set score=greatest(cardz_high_scores.score,excluded.score);
create or replace function public.cardz_leaderboard() returns table("position" bigint, player text, score bigint, is_self boolean)
language sql stable security definer set search_path = pg_catalog, public as $$
  with ranked as (
    select row_number() over(order by coalesce(h.score,0) desc,p.id) as "position",
      case when length(coalesce(p.email,''))>=5 then left(p.email,2)||'***'||right(p.email,2) else '***' end as player,
      coalesce(h.score,0) as score, p.id=auth.uid() as is_self
    from public.profiles p left join public.cardz_high_scores h on h.user_id=p.id
    where p.is_authorized and exists(select 1 from public.profiles caller where caller.id=auth.uid() and caller.is_authorized)
  ) select r."position",r.player,r.score,r.is_self from ranked r where r."position"<=10 or r.is_self order by r."position";
$$;
revoke all on function public.cardz_leaderboard() from public,anon;
grant execute on function public.cardz_leaderboard() to authenticated;
