source "https://rubygems.org"

gem "jekyll", "~> 4.4"
# gem "github-pages", group: :jekyll_plugins

group :jekyll_plugins do
  gem "jekyll-feed", "~> 0.17"
  gem "jekyll-file-size"
  gem "jekyll-node-module"
  gem "jekyll-redirect-from"
  gem "jekyll-seo-tag", "~> 2.8"
  gem "jekyll-sitemap", "~> 1.4"
end

install_if -> { RUBY_PLATFORM =~ %r!mingw|mswin|java! } do
  gem "tzinfo", "~> 2.0"
  gem "tzinfo-data"
end

gem "wdm", "~> 0.2", :install_if => Gem.win_platform?

gem "bigdecimal"

# eventmachine 1.2.7 fails to compile on Ruby 4.1 (Data_Wrap_Struct removed); remove once a new release is published
gem "eventmachine", github: "eventmachine/eventmachine"
