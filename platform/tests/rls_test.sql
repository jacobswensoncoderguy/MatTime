-- RLS checks. Each block prints PASS or FAIL. Users: A admin (Jake), B paid parent Eagle, C unpaid parent Eagle, D paid parent other school, E editor Eagle, F comped.
\set ON_ERROR_STOP 0
\pset tuples_only on
grant all on all tables in schema public to service_role;
insert into auth.users values
 ('00000000-0000-0000-0000-00000000000a','a@x'),('00000000-0000-0000-0000-00000000000b','b@x'),('00000000-0000-0000-0000-00000000000c','c@x'),
 ('00000000-0000-0000-0000-00000000000d','d@x'),('00000000-0000-0000-0000-00000000000e','e@x'),('00000000-0000-0000-0000-00000000000f','f@x');
insert into districts values ('west-ada','West Ada');
insert into schools(id,district_id,name,flo_team,join_code) values ('eagle','west-ada','Eagle MS','Eagle','EAGLE123'),('lc','west-ada','Lewis and Clark MS','Lewis','LEWIS456');
insert into profiles(user_id,is_admin,comp_until) values ('00000000-0000-0000-0000-00000000000a',true,null),('00000000-0000-0000-0000-00000000000f',false,now()+interval '30 days');
insert into subscriptions(user_id,status,current_period_end) values ('00000000-0000-0000-0000-00000000000b','active',now()+interval '20 days'),
 ('00000000-0000-0000-0000-00000000000d','active',now()+interval '20 days'),('00000000-0000-0000-0000-00000000000c','canceled',now()-interval '1 day'),
 ('00000000-0000-0000-0000-00000000000e','active',now()+interval '20 days');
insert into memberships values ('00000000-0000-0000-0000-00000000000b','eagle','parent'),('00000000-0000-0000-0000-00000000000c','eagle','parent'),
 ('00000000-0000-0000-0000-00000000000d','lc','parent'),('00000000-0000-0000-0000-00000000000e','eagle','editor');
insert into docs values ('eagle','meets/2026-12-08','meets','2026-12-08','{"title":"Eagle at LC","kid":"Kid Name"}'),('lc','meets/2026-12-08','meets','2026-12-08','{"title":"LC home"}');

create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', coalesce(u,''), false);
  if u is null then execute 'set role anon'; else execute 'set role authenticated'; end if; end $$;

-- 1 anon reads nothing (expected: permission denied, so no FAIL line prints)
reset role; select pg_temp.as_user(null);
select 'FAIL 1 anon read '||count(*) from docs;
reset role;
-- anon select raises permission error rather than returning rows; treat error as pass
-- 2 paid Eagle parent reads Eagle only
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select case when (select string_agg(school_id,',') from docs) = 'eagle' then 'PASS 2 paid parent sees own school only' else 'FAIL 2 '||coalesce((select string_agg(school_id,',') from docs),'none') end;
-- 3 paid parent can't write docs
update docs set data='{}' where school_id='eagle';
select case when (select data->>'title' from docs where school_id='eagle')='Eagle at LC' then 'PASS 3 parent cannot edit sheet' else 'FAIL 3' end;
-- 4 parent can't read join codes
reset role; select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select 'FAIL 4 read join_code: '||join_code from schools limit 1;  -- expected: permission denied
select case when mt_join_code('eagle') is null then 'PASS 4b parent gets no join code' else 'FAIL 4b' end;
-- 5 parent cannot grant self admin or comp
reset role; select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
insert into profiles(user_id,is_admin) values ('00000000-0000-0000-0000-00000000000b',true);
reset role; select case when not exists(select 1 from profiles where user_id='00000000-0000-0000-0000-00000000000b' and is_admin) then 'PASS 5 no self-admin' else 'FAIL 5' end;
-- 5b parent cannot make self editor
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
update memberships set role='editor' where user_id='00000000-0000-0000-0000-00000000000b';
reset role; select case when (select role from memberships where user_id='00000000-0000-0000-0000-00000000000b')='parent' then 'PASS 5b no self-editor' else 'FAIL 5b' end;
-- 6 unpaid parent reads nothing
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select case when (select count(*) from docs)=0 then 'PASS 6 unpaid parent sees nothing' else 'FAIL 6' end;
-- 7 unpaid parent cannot fake a subscription
insert into subscriptions(user_id,status) values ('00000000-0000-0000-0000-00000000000c','active');
update subscriptions set status='active' where user_id='00000000-0000-0000-0000-00000000000c';
reset role; select case when (select status from subscriptions where user_id='00000000-0000-0000-0000-00000000000c')='canceled' then 'PASS 7 cannot fake subscription' else 'FAIL 7' end;
-- 8 editor can write own school, not other school
select pg_temp.as_user('00000000-0000-0000-0000-00000000000e');
update docs set data=data||'{"edited":true}' where true;
reset role; select case when (select data ? 'edited' from docs where school_id='eagle') and not (select data ? 'edited' from docs where school_id='lc') then 'PASS 8 editor scoped to school' else 'FAIL 8' end;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000e');
insert into docs values ('lc','meets/x','meets','x','{}');
reset role; select case when not exists(select 1 from docs where school_id='lc' and path='meets/x') then 'PASS 8b editor cannot insert into other school' else 'FAIL 8b' end;
-- 9 join with code works; wrong code fails
select pg_temp.as_user('00000000-0000-0000-0000-00000000000f');
select case when mt_join_school('lewis456')='lc' then 'PASS 9 join code works' else 'FAIL 9' end;
select mt_join_school('WRONG');
select case when (select count(*) from docs)=1 and (select school_id from docs)='lc' then 'PASS 9b comped member reads joined school' else 'FAIL 9b' end;
-- 10 follows: own only, must be member
insert into follows(user_id,school_id,wrestler) values ('00000000-0000-0000-0000-00000000000f','lc','Kid A');
insert into follows(user_id,school_id,wrestler) values ('00000000-0000-0000-0000-00000000000f','eagle','Kid B');
insert into follows(user_id,school_id,wrestler) values ('00000000-0000-0000-0000-00000000000b','lc','Kid C');
reset role; select case when (select count(*) from follows)=1 then 'PASS 10 follows own + member only' else 'FAIL 10 '||(select count(*) from follows) end;
-- 11 other parent can't see follows/push of others
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select case when (select count(*) from follows)=0 then 'PASS 11 follows private' else 'FAIL 11' end;
-- 12 admin sees all docs
reset role; select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select case when (select count(*) from docs)=2 then 'PASS 12 admin sees all' else 'FAIL 12' end;
select case when mt_join_code('eagle')='EAGLE123' then 'PASS 12b admin gets join code' else 'FAIL 12b' end;
-- 13 school list readable without codes
reset role; select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select case when (select count(*) from school_list)=2 then 'PASS 13 school list visible' else 'FAIL 13' end;
-- 14 guesslog needs access
insert into guesslog(user_id,school_id,meet_id,row_key,data) values ('00000000-0000-0000-0000-00000000000c','eagle','2026-12-08','m1|3','{}');
reset role; select case when (select count(*) from guesslog)=0 then 'PASS 14 unpaid cannot log guesses' else 'FAIL 14' end;
