-- Each direction of the friends/shared inbox can seek its next page in index order.
CREATE INDEX relationships_requester_page ON relationships(requester,created_at DESC,id);
CREATE INDEX relationships_recipient_page ON relationships(recipient,created_at DESC,id);
CREATE INDEX shared_requester_page ON shared_items(requester,created_at DESC,id);
CREATE INDEX shared_recipient_page ON shared_items(recipient,created_at DESC,id);
