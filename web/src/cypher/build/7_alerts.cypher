UNWIND $rows AS x
CREATE (:Alert {id: x.id, header: x.header, effect: x.effect, cause: x.cause,
  active_from: x.active_from, active_to: x.active_to, embedding: vector(x.emb, 384, FLOAT32)})
