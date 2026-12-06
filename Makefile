.PHONY: up down test dev scan hooks

up:
	docker compose up -d --wait

down:
	docker compose down -v

test:
	cd server && npm test

dev:
	cd server && npm run dev

scan:
	gitleaks detect --no-banner --redact

hooks:
	git config core.hooksPath .githooks
