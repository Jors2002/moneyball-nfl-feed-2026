"""Exact scenario matrix for shortlisted FA candidates, not an execution engine."""
from itertools import combinations
from moneyball8_decisions import evaluate_transaction, _ids

def enumerate_waivers(roster_ids, candidate_ids, players_by_week, horizons, *,
                      capacity=14, max_adds=1, protected_ids=(),
                      locked_by_week=None, locked_bench_by_week=None, claimability=None):
    roster = _ids(roster_ids,"roster")
    candidates = _ids(candidate_ids,"candidates")
    protected = set(_ids(protected_ids,"protected"))
    if set(roster)&set(candidates) or not protected<=set(roster) or len(roster)>capacity:
        raise ValueError("Invalid roster/candidate/protected membership")
    if max_adds not in (1,2) or type(max_adds) is not int:
        raise ValueError("One or two acquisitions required")
    # Pairwise combinatorics need a short list; never silently truncate.
    if max_adds==2 and len(candidates)>20:
        raise ValueError("Shortlist at most 20 candidates for two-add scenarios")
    all_locks=set()
    for locks in (locked_by_week or {}).values(): all_locks.update(map(str,locks.values()))
    for ids in (locked_bench_by_week or {}).values(): all_locks.update(map(str,ids))
    if not all_locks<=set(roster):
        raise ValueError("Lock outside current roster")
    kwargs={"capacity":capacity,"locked_by_week":locked_by_week,"locked_bench_by_week":locked_bench_by_week}
    baseline=evaluate_transaction(roster,[],[],players_by_week,horizons,**kwargs)
    rows=[]
    for count in range(1,max_adds+1):
        for adds in combinations(candidates,count):
            # Compare all cuts needed, plus no-cut when roster capacity allows.
            minimum=max(0,len(roster)+count-capacity)
            # Do not create gratuitous empty roster slots.
            for size in range(minimum,min(count,len(roster))+1):
                for drops in combinations(roster,size):
                    record={"adds":list(adds),"drops":list(drops),
                            "protected_review":sorted(set(drops)&protected),
                            "claimability":{p:(claimability or {}).get(p,"UNKNOWN") for p in adds},
                            "execution_authorized":False}
                    if set(drops)&all_locks:
                        rows.append({**record,"status":"BLOCKED_LOCKED_PLAYER","comparison":None})
                        continue
                    result=evaluate_transaction(roster,adds,drops,players_by_week,horizons,**kwargs)
                    coverage={w:{"before_missing":v["before"]["missing_slots"],
                                 "after_missing":v["after"]["missing_slots"],
                                 "delta":v["delta"]} for w,v in result["weeks"].items()}
                    rows.append({**record,"status":"CANDIDATE_ONLY",
                                 "comparison":result,"coverage":coverage})
    return {"no_move":baseline,"alternatives":rows,"evaluated_count":len(rows),
            "authorization":False,
            "limitations":["Points and availability are supplied scenarios, not verified by this matrix.",
                           "No fake point delta when baseline lacks a starter.",
                           "IR, actual waiver priority, eligibility, timing and protected-asset reversal need external review."]}
