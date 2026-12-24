// Cut from X's script abs.twimg.com/x-web/x-web/assets/deed97f77-cb93ee9efd690.js (2026-12-24).

export const X_WEB_IDS = {
  FavoriteTweet: "gWHQmsY1Atd_XuOoMR2v5A",
  UnfavoriteTweet: "jd_5MSDRzKH4MJ3c4BmrqQ",
  CreateRetweet: "lBRHQaQKWQwF0eaGzH209w",
  DeleteRetweet: "TSIYEnua4u_yleM5nrWzFw",
} as const;

/** The params block of each mutation, in X's own notation. */
export const X_WEB_PARAMS = {
  FavoriteTweet:
    "params:{id:`gWHQmsY1Atd_XuOoMR2v5A`,metadata:{},name:`FavoriteTweet`,operationKind:`mutation`,text:null}",
  UnfavoriteTweet:
    "params:{id:`jd_5MSDRzKH4MJ3c4BmrqQ`,metadata:{},name:`likeButtonControlUnfavoriteMutation`,operationKind:`mutation`,text:null}",
  CreateRetweet:
    "params:{id:`lBRHQaQKWQwF0eaGzH209w`,metadata:{},name:`CreateRetweet`,operationKind:`mutation`,text:null}",
  DeleteRetweet:
    "params:{id:`TSIYEnua4u_yleM5nrWzFw`,metadata:{},name:`retweetButtonUnretweetMutation`,operationKind:`mutation`,text:null}",
} as const;

export const X_WEB_SOURCE = Object.values(X_WEB_PARAMS)
  .map((params) => `kind:\`Request\`,operation:{kind:\`Operation\`},${params}}})()`)
  .join(",");
