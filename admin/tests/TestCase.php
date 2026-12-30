<?php

namespace Tests;

use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use RuntimeException;

abstract class TestCase extends BaseTestCase
{
    protected function setUpTraits()
    {
        // RefreshDatabase 會清掉整個資料庫，只准對名稱以 _test 結尾的跑。
        $database = (string) config('database.connections.'.config('database.default').'.database');
        if (! str_ends_with($database, '_test')) {
            throw new RuntimeException("測試只能跑在 *_test 資料庫，現在是「{$database}」");
        }

        return parent::setUpTraits();
    }
}
