UNWIND $rows AS x
CREATE (:Line {id: x.id, name: x.name, color: x.color, mode: x.mode})
