-- Zbroj iz postojećih pokušaja. Odvojeno od izmjene tablice, da upis pokušaja za to vrijeme ne čeka.
-- Smije se ponoviti: računa ispočetka.
select public.refresh_predmet_progress(x.user_id, x.predmet)
from (select distinct s.user_id, public.derive_predmet_from_subject(s.subject) as predmet from public.sim_progress s) x
where x.predmet is not null
order by x.user_id, x.predmet;
