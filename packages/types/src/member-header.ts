/**
 * On a request made for one member (the language they chose, their profile, their notes about other players): the member
 * whose page makes it. The cookie alone says who is signed in now, which after a sign-in in another tab is somebody else.
 * Then nothing is read or changed: 409 account_changed.
 */
export const MEMBER_HEADER = 'x-jc-member';
